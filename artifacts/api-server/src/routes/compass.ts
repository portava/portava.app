import { providerModel } from "../lib/providerVersions.js";
/**
 * Compass API routes
 *
 * GET /api/compass/me/context
 *   Returns the calling user's current Compass context state, resolved intent mode,
 *   and a safe public subset of their Compass profile.
 *   Auth required. Gated by COMPASS_ENABLED flag.
 *
 * GET /api/compass/feed
 *   Returns the first page of all Compass sections.
 *   Auth required. Gated by COMPASS_ENABLED and COMPASS_FEED_ENABLED flags.
 *   Query params:
 *     cursor   — base64url pagination cursor from a previous response
 *
 * GET /api/compass/feed/section/:section
 *   Returns a single named section.
 *   Auth required. Gated by COMPASS_ENABLED.
 *   Query params:
 *     cursor   — pagination cursor
 */
import { createHash, randomUUID } from "node:crypto";
import { refuseExplicitTripAdd } from "../compass/CompassTripActionGate.js";
import { itineraryOutline, itineraryPromptForTurn, requestedItineraryCity } from "../compass/CompassItineraryOutline.js";
import { CompassVenueStream, groundVenueTerms } from "../compass/CompassVenueTerms.js";
import { priorCompassCards, compassReasoningPolicy, compassFocusLines } from "../compass/CompassTurnContext.js";
import { Router, type Response } from "express";
import { z } from "zod";
import { COMPASS_QUICK_ACTION_TYPES } from "../lib/compassDecisionActions.js";
import { requireUser, sendError, canEditPlan, isAcceptedTripMember, isLiveTripMember } from "../lib/http.js"; import { isExcluded, readBlockExclusions } from "../lib/exclusionSet.js"; import { isAdmin } from "../lib/requireAdmin.js";
import { getServiceClient } from "../lib/supabase.js";
import {
  tripKernelClient,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
} from "../domain/trips/commands/tripKernel.js";
import {
  buildConsumerProjection,
  explicitIntentBoost,
  genericInterestWeight,
  readVisibleExplicitIntent,
  sharedItems,
} from "../services/passport/PassportConsumerProjections.js";
import { mapLimit } from "../services/telegraph/inboxReads.js";
import { allowDiscoveryPersonCard } from "../services/passport/PassportConsumerAccess.js";
import { readCompassTrailReview } from '../lib/masterRanking/wholeTrail.js';
import { isCompassEnabled, isEnabled, fetchCompassFlags, getFlagLoad } from "../compass/flags.js"; import { onlySuggestable } from "../lib/chosenVisibility.js"; import { readBoostPreference, saveBoostPreference } from "../compass/CompassActiveUserRewardEngine.js";
import { isFlagEnabled as isPlatformFlagEnabled } from "../lib/featureFlags.js"; import { forgetReleasedScopes } from "../lib/liveClaimRead.js";
import { buildCompassHomeProjection } from "./compassHome.js";
import {
  assembleAskKernel,
  formatHomeProjectionLines,
  formatKernelLines,
  formatOpportunityLines,
  runWithAskProjections,
  type AskRankingProjections,
} from "../compass/CompassPlatformContext.js";
import { buildOpportunities, opportunityWorldValueKeys, projectForSurface, type SurfaceProjection } from "../lib/opportunityEngine.js";
import { parseIntentMode } from "../lib/intentModes.js";
import { certifiedLayoverSnapshot, isDegradedRefusal, type LayoverSnapshot } from "../services/airport/LayoverSnapshot.js";
import { certifiedLayoverAnswerWithFacts, isAirsideLayoverQuestion, LAYOVER_STATE_UNREADABLE_MESSAGE, LAYOVER_VERDICT_UNREADABLE_MESSAGE } from "../services/airport/layoverQuestionScope.js";
import {
  ALGORITHM_VERSION_KEY,
  COMPASS_RANKING_ALGORITHM_VERSION,
} from "../compass/CompassAlgorithmVersion.js";
import { checkRateLimit } from "../lib/rateLimit.js";
import { getCompassProfile, invalidateCompassProfile, readCompassAudience } from "../compass/CompassProfileService.js";
import { logCompassImpression } from "../lib/rankLog.js";
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine.js";
import {
  MAP_INTENT_LABELS,
  itemMatchesIntent,
  parseTemporaryIntent,
} from "../compass/CompassTemporaryIntent.js";
import { resolveLocalHour, parseTzOffsetParam } from "../lib/localTime.js";
import { timeOfDayForHour } from "./compassHome.js";
import { deriveIntentMode } from "../compass/CompassIntentModeEngine.js";
import { wrapUgc } from "../compass/CompassStructuredContext.js";
import {
  buildStructuredCompassContext,
  formatStructuredContextLines,
  buildModeWeightingLines,
} from "../compass/CompassStructuredContext.js";
import { buildDestinationContextLines } from "../compass/CompassGraphEngine.js";
import { buildFeed, buildSection, SECTION_NAMES, type SectionName, type FeedPage } from "../compass/CompassFeedBuilder.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hydrateCompassItems, currentCompassSources } from "../compass/CompassItemHydrator.js"; import { readQuestion } from "../compass/CompassQuestion.js"; import { whatItIs } from "../compass/CompassQuestionMatch.js"; import { answerOnMap } from "../compass/CompassMapAnswer.js";
import {
  buildFrontLoadPayload,
  buildPreloadManifest,
  recordNavigationEvent,
  type NetworkHint,
  type BatteryHint,
} from "../compass/CompassFrontLoadEngine.js";
import { describePreferences, forgetCachedChoices, saveCompassPreferences, type AlreadyThere } from "../compass/CompassPreferencesStore.js"; import { compassPreferencesPatchSchema } from "../lib/compassChoices.js"; import { captureCacheBuild, getCachedFeed, setCachedFeed, invalidate as invalidateCompassFeed } from "../compass/CompassCacheEngine.js";
import {
  resolveExplanation,
  isSensitiveKey,
  decodeRecommendationToken,
  encodeRecommendationToken,
} from "../compass/CompassExplanationEngine.js";
import { buildWhyThisText, presentableFactors } from "../compass/CompassRecommendationEngine.js"; import { forgetAppliedNudges } from "../compass/CompassOutcomeEngine.js";
import {
  processFeedback,
  FEEDBACK_ACTIONS,
  type FeedbackAction,
} from "../compass/CompassFeedbackEngine.js";
import { triggerOnDemandScan } from "../lib/compassAbuseScanScheduler.js";
import type {
  CompassContextResponse,
  CompassFallbackResponse,
  CompassProfilePublic,
} from "../compass/types.js";
import {
  buildFallbackFeed, safetyOnlyFallback,
  isFallbackModeEnabled,
} from "../compass/CompassFallbackFeedBuilder.js";
import { logSearchNudge } from "../compass/CompassSearchDecayService.js";
import {
  TRIP_SURFACE_TYPES,
  PASSPORT_SURFACE_TYPES,
  passesTripFilter,
  passesPassportFilter, unreadOnSurface,
} from "../compass/CompassSurfaceFilters.js";
import { readTripAttention, applyAttentionSuppression, attentionOnTheWire, type AttentionReading } from "../domain/trips/policies/TripAttentionFilter.js";
import { buildUiBlocks, type CompassUiBlock } from "../compass/CompassUiBlocks.js";
import {
  listMemories,
  teachMemory, MemoryAudienceChanged,
  MemoryRevisionChanged,
  updateMemory,
  forgetMemory,
  buildMemoryPromptBlock,
  compressConversationIfDue,
  MEMORY_SCOPES,
  type MemoryScope,
} from "../compass/CompassMemoryService.js";
import { buildProjectedMemoryBlock } from "../compass/ProjectedMemoryPrompt.js";
import { buildRememberSurface } from "../compass/PassportRemembersService.js";
import { generateRecap, buildOnThisDay, type RecapKind } from "../compass/MemoryRecapsService.js"; import { trackPartialToolLog, partialToolLogOf, compassAiFailureFallback, compassAiFailureFallbackWithRetrieval } from "../compass/compassMemoryFallback.js"; // census H266: the deterministic Memory fallback
import { CompassReasoningBudget, CompassReasoningTimeout } from "../compass/CompassReasoningBudget.js";
import { recordIntentFromQuery } from "../lib/intentMemory.js";
import { buildLiveChatContextLines }             from "../compass/CompassLiveEngine.js";
import {
  buildTripContextLines,
  buildTripWorldContext,
  formatTripWorldContextLines,
}                                                from "../compass/CompassTripContext.js";
import { getOpenAI }                             from "../lib/openai.js";
import { COMPASS_ASK_PROMPT, COMPASS_ASK_PROMPT_VERSION } from "../lib/prompts/compass-v1.js";
import {
  getOrCreateConversation,
  appendSystemEvent,
  modelTurns,
  loadHistory,
  appendMessage,
  touchConversation,
}                                                from "../services/compass/CompassConversationService.js";
import {
  classify as classifyIntent,
  CLASSIFIER_CONTEXT_TURNS,
  type IntentClassification,
} from "../services/compass/CompassIntentClassifier.js";
import { getWeatherContext as getWeatherForAsk }  from "../lib/weatherCache.js";
import {
  COMPASS_TOOL_DEFINITIONS,
  COMPASS_TOOLS_PROMPT_ADDENDUM,
  executeCompassTool,
  type AddToTripProposal,
  type ToolExecution,
} from "../compass/CompassTools.js";
import {
  EMPTY_GROUNDING_EVIDENCE,
  enforceCompassGroundingEnvelope,
  mergeGroundingEvidence,
  readGroundingEvidence,
  type GroundingEvidence,
  type GroundingResult,
} from "../compass/CompassGroundingEnvelope.js";
import {
  buildLiveClaimContext,
  type LiveClaimSubject,
} from "../compass/CompassLiveClaimContext.js";
import {
  buildSensingPresenceContext,
  sensingCohortRefsForZones,
} from "../compass/CompassSensingPresenceProducer.js";
import { buildCompassContext as buildLocationCompassContext } from "../services/location/CompassLocationContext.js";
import { buildCompassMediaContext, formatMediaContextLines } from "../compass/CompassMediaContext.js";
import { resolveViewer as resolveMediaViewer } from "../services/media/MediaProjectionService.js";
import { checkCompassActionRestriction, sendCompassRestrictionRefusal } from "../compass/CompassRestrictionGate.js";
import { addedMeanwhile, findVisibleSourcedPlanItem } from "../server/trips/privateAnchorShares.js"; import { acceptedTripRows } from "../compass/CompassCurrentTrip.js"; import { buildTripCompassOwnedTripsProjection, buildTripCompassTripsByOwnersProjection, buildTripCompassTripSummaryProjection } from "../domain/trips/projections/TripCompassTripSummaryProjection.js"; import { comingTripsTold } from "../domain/trips/policies/comingTripsTold.js"; import { buildTripCompassTripMemberIdsProjection } from "../domain/trips/projections/TripCompassMembershipProjection.js"; import { acceptTripProjection, TRIP_PROJECTION_SCHEMA_VERSION } from "../domain/trips/contracts/TripProjectionEnvelope.js"; // D-65 duplicate guard: lane C's one rule for every add-to-plan door; census-compass CT-02: Compass reads Trips through its typed projections (these imports are on this line so no cited line moves)

import { publishSurfaceConsent, readSurfaceConsent } from "../lib/masterRanking/publish.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js";
const router = Router();
router.get('/compass/trips/:tripId/trail-reviews/:request', readCompassTrailReview);
router.get("/compass/settings/event-menu/:surface/consent", readSurfaceConsent);
router.post("/compass/settings/event-menu/:surface/consent", publishSurfaceConsent);

/* ── Traveler-local hour ─────────────────────────────────────────────────────
 * Time-of-day context must follow the traveler's clock, not the server's.
 * Same resolution as Compass Home (lib/localTime.ts):
 *   client tzOffsetMinutes (query or body) → stored timezone → UTC.
 * Never throws — falls back to the raw UTC hour on any failure.
 */
/* Test hook: the feed response doesn't expose its internal context, so tests
 * observe the last computed feed signals here. */
let _lastFeedContext: { hourUtc: number; contextState: string } | null = null;
export function _getLastFeedContext(): { hourUtc: number; contextState: string } | null {
  return _lastFeedContext;
}

/**
 * Feed/section cache keys must include the client's tz offset so a traveler
 * crossing a time-of-day boundary (or switching timezones) is never served a
 * cached payload built for the previous local-hour bucket. Mirrors
 * compassHome's homeCacheKey, which keys by `tzOffsetMinutes ?? "auto"`.
 *
 * When the client sends NO offset ("auto"), the offset alone can't partition
 * time-of-day: the resolved local hour (from the traveler's stored timezone)
 * may cross a bucket boundary within the cache TTL, briefly serving the
 * previous bucket's styling. So the "auto" path additionally keys by the
 * resolved time-of-day bucket (morning/afternoon/evening/night).
 */
export function feedCacheKey(
  prefix: "feed" | `section:${string}`,
  cursor: string | undefined,
  tzOffsetMinutes: number | null,
  resolvedLocalHour?: number | null,
  privacyRevision = "initial",
): string {
  const tzPart =
    tzOffsetMinutes !== null
      ? typeof resolvedLocalHour === "number" && Number.isFinite(resolvedLocalHour)
        ? `${tzOffsetMinutes}-${timeOfDayForHour(resolvedLocalHour)}`
        : String(tzOffsetMinutes)
      : typeof resolvedLocalHour === "number" && Number.isFinite(resolvedLocalHour)
        ? `auto-${timeOfDayForHour(resolvedLocalHour)}`
        : "auto";
  return `v3:${prefix}:tz${tzPart}:${privacyRevision}:${cursor ?? "first_page"}`;
}

function tzOffsetForRequest(req: { query?: unknown; body?: unknown }): number | null {
  try {
    const raw =
      (req.query as any)?.tzOffsetMinutes ?? (req.body as any)?.tzOffsetMinutes;
    return parseTzOffsetParam(raw);
  } catch {
    return null;
  }
}

async function localHourForRequest(
  sc: any,
  userId: string,
  req: { query?: unknown; body?: unknown },
): Promise<number> {
  try {
    const raw =
      (req.query as any)?.tzOffsetMinutes ?? (req.body as any)?.tzOffsetMinutes;
    return await resolveLocalHour(sc, userId, parseTzOffsetParam(raw));
  } catch {
    return new Date().getUTCHours();
  }
}

// ── Feed recommendation enrichment ────────────────────────────────────────────
// Generates HMAC-signed recommendationId tokens for each feed item, adds them
// to the response payload (so the client can call /why), and returns DB rows
// ready for pre-registration in compass_served_recommendations.
//
// Tokens are generated exactly once per item — same token used for both the
// response and the DB write (no double-generation).

export interface RecommendationRow {
  user_id:           string;
  recommendation_id: string;
  explanation_key:   string;
  item_id:           string;
  item_type:         string;
  section_name:      string;
  /** Phase 7 — grounded ranking snapshot { compassMatch, communityScore, factors } */
  ranking_factors:   Record<string, unknown> | null;
}

/**
 * Build the Phase 7 ranking snapshot stored alongside a served recommendation.
 *
 * Trips §18 (census-compass CT-13): the snapshot carries the stored INPUTS and,
 * since this pass, the VERSIONED ALGORITHM that turned them into this pick. It
 * goes in the existing `ranking_factors` JSONB rather than a new column — the
 * reader below takes named keys, so an added key is additive and needs no
 * migration — and it is what makes "why was I shown this?" answerable a month
 * later, when the weights have moved.
 */
export function rankingSnapshot(item: {
  compassMatch?: number;
  communityScore?: number;
  rankingFactors?: unknown[];
}): Record<string, unknown> | null {
  if (typeof item.compassMatch !== "number" && typeof item.communityScore !== "number") return null;
  return {
    compassMatch:   item.compassMatch   ?? null,
    communityScore: item.communityScore ?? null,
    factors:        Array.isArray(item.rankingFactors) ? item.rankingFactors.slice(0, 8) : [],
    [ALGORITHM_VERSION_KEY]: COMPASS_RANKING_ALGORITHM_VERSION,
  };
}

export function enrichFeedWithRecommendationIds(
  userId: string,
  feed:   Pick<FeedPage, "sections">,
  sectionName?: string,
): { enrichedFeed: object; registrationRows: RecommendationRow[] } {
  const servingId = randomUUID();
  const registrationRows: RecommendationRow[] = [];

  const enrichedSections = feed.sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      const entity = item.item ?? (item as { id?: string; type?: string });
      const token = encodeRecommendationToken({
        userId, servingId,
        itemId:         String(entity.id ?? ""),
        itemType:       String(entity.type ?? ""),
        sectionName:    sectionName ?? item.section,
        explanationKey: item.explanationKey,
      });
      registrationRows.push({
        user_id:           userId,
        recommendation_id: token,
        explanation_key:   item.explanationKey,
        item_id:           String(entity.id ?? ""),
        item_type:         String(entity.type ?? ""),
        section_name:      sectionName ?? item.section,
        ranking_factors:   rankingSnapshot(item),
      });
      return { ...item, recommendationId: token };
    }),
  }));

  return { enrichedFeed: { ...feed, sections: enrichedSections }, registrationRows: dedupeByRecommendationId(registrationRows) };
}

/**
 * Tokens are deterministic within a single response, so the same item
 * appearing twice in one page yields duplicate recommendation_ids. Postgres
 * rejects an upsert batch containing duplicates of the ON CONFLICT key
 * ("cannot affect row a second time", code 21000) — which would silently drop
 * the WHOLE registration batch. Dedupe before writing.
 */
export function dedupeByRecommendationId(rows: RecommendationRow[]): RecommendationRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.recommendation_id)) return false;
    seen.add(r.recommendation_id);
    return true;
  });
}

// Cache ranking work, never visibility or withdrawal state. Reissue the
// receipt even for a cache hit without mutating the cached object.
async function registerPage(sc: SupabaseClient, userId: string, page: Pick<FeedPage, "sections">, res: Response, sectionName?: string) {
  const { enrichedFeed, registrationRows } = enrichFeedWithRecommendationIds(userId, page, sectionName);
  if (registrationRows.length) {
    const { error } = await sc.from("compass_served_recommendations")
      .upsert(registrationRows, { onConflict: "recommendation_id" });
    if (error) {
      sendError(res, "degraded_unavailable", "Could not verify recommendation receipts.");
      return null;
    }
  }
  return enrichedFeed;
}

// ── Chat uiBlock recommendation enrichment ────────────────────────────────────
// Attaches a signed recommendationToken to every hydrated place/event entity in
// the /api/compass/ask uiBlocks (same HMAC token scheme as the feed), and
// returns registration rows for compass_served_recommendations so chat-card
// "viewed" outcomes attribute to this serving — not just the item id.
// Mutates the blocks in place; deduped rows are ready to upsert.

const CHAT_SECTION_NAME = "compass_chat";

export function enrichUiBlocksWithRecommendationTokens(
  userId: string,
  blocks: CompassUiBlock[],
): RecommendationRow[] {
  const rows: RecommendationRow[] = [];
  const servingId = randomUUID();

  const attach = (entity: { id: string; recommendationToken?: string }, itemType: "place" | "event") => {
    if (!entity.id) return;
    if (!entity.recommendationToken) {
      const explanationKey = `${CHAT_SECTION_NAME}:${itemType}`;
      entity.recommendationToken = encodeRecommendationToken({
        userId, servingId,
        itemId:         entity.id,
        itemType,
        sectionName:    CHAT_SECTION_NAME,
        explanationKey,
      });
      rows.push({
        user_id:           userId,
        recommendation_id: entity.recommendationToken,
        explanation_key:   explanationKey,
        item_id:           entity.id,
        item_type:         itemType,
        section_name:      CHAT_SECTION_NAME,
        ranking_factors:   null,
      });
    }
  };

  for (const blk of blocks) {
    if (blk.type === "place_cards" || blk.type === "map") {
      for (const p of blk.places) attach(p, "place");
    } else if (blk.type === "event_cards") {
      for (const e of blk.events) attach(e, "event");
    } else if (blk.type === "comparison") {
      for (const r of blk.rows) {
        if (r.place) attach(r.place, "place");
        if (r.event) attach(r.event, "event");
      }
    }
  }
  return dedupeByRecommendationId(rows);
}

router.get("/compass/me/context", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Feature flag gate
  const enabled = await isCompassEnabled(sc);
  if (!enabled) {
    const fallback: CompassFallbackResponse = {
      fallback: true,
      contextState: "normal",
      intentMode: { primary: "explore_now", secondary: [] },
    };
    req.log.info({ userId: user.id }, "compass: COMPASS_ENABLED=false, returning fallback");
    res.json(fallback);
    return;
  }

  try {
    const privacy = await feedPrivacy(sc, user.id);
    if (!privacy || typeof privacy === "string") {
      sendError(res, "degraded_unavailable", "Could not verify recommendation settings.");
      return;
    }
    const profile = await profileForChoices(sc, user.id, privacy);

    // Build signals from profile (traveler's local clock + profile booleans)
    const signals = defaultSignals(
      profile,
      await localHourForRequest(sc, user.id, req),
    );

    // Compute context and intent mode
    const context    = buildCompassContext(profile, signals);
    const intentMode = deriveIntentMode(context);

    // Safe public subset — no block counts, no raw scores
    const publicProfile: CompassProfilePublic = {
      userId:          profile.userId,
      budgetStyle:     profile.budgetStyle,
      travelStyles:    profile.travelStyles,
      safetyPreference: profile.safetyPreference,
      currentCity:     profile.currentCity,
      trustLevel:      profile.trustLevel,
      hasActiveTrip:   profile.hasActiveTrip,
      hasActiveBooking: profile.hasActiveBooking,
    };

    const response: CompassContextResponse = {
      contextState: context.contextState,
      intentMode,
      profile: publicProfile,
      computedAt: context.computedAt,
    };

    if (await stillAuthorized(sc, user.id, privacy.revision, res)) res.json(response);
  } catch (err) {
    req.log.error({ err }, "compass: context computation failed");
    // COMPASS_FALLBACK_MODE_ENABLED check is intentionally omitted here —
    // we always return a safe fallback on unexpected errors.
    const fallback: CompassFallbackResponse = {
      fallback: true,
      contextState: "normal",
      intentMode: { primary: "explore_now", secondary: [] },
    };
    res.json(fallback);
  }
});

// ── Feed query schema ─────────────────────────────────────────────────────────

// A worker may have no local record of another worker's settings update.
// Bind the cache to the same choices used for this build, before either cache
// lookup. Only a confirmed absent row may use first-access defaults.
async function feedPrivacy(sc: SupabaseClient, userId: string) {
  try {
    const [choices, audience, context] = await Promise.all([
      sc.from("compass_settings").select(SETTINGS_SELECT_COLS).eq("user_id", userId).maybeSingle(),
      readCompassAudience(sc, userId),
      sc.from("compass_recent_context").select("signals,expires_at").eq("user_id", userId).maybeSingle(),
    ]);
    if (typeof audience === "string") return audience;
    if (choices.error || !audience || context.error) return null;
    const prefs = audience.preferences;
    const parsed = choices.data === null ? null : feedPrivacySchema.safeParse(choices.data);
    if (parsed && !parsed.success) return null;
    const settings = parsed?.data ?? DEFAULT_COMPASS_SETTINGS;
    const ids = z.array(z.string().min(1));
    const ignored = ids.safeParse(prefs.data?.ignored_item_ids ?? []);
    const suppressed = ids.safeParse(context.data?.signals?.session_suppressed_ids ?? []);
    if (!ignored.success || !suppressed.success) return null;
    const expiry = Date.parse(context.data?.expires_at ?? "");
    if (suppressed.data.length && !Number.isFinite(expiry)) return null;
    const temporary = expiry > Date.now() ? suppressed.data : [];
    // A remote hide need not invalidate this worker's private cache. Use the
    // same inputs for both its key and the actual candidate filter.
    const outgoing = [...audience.blocks.outgoing].sort();
    const incoming = [...audience.blocks.incoming].sort();
    const muted = [...audience.mutes.ids].sort();
    // Every choice of the Compass Preferences page, so that one saved on another
    // server is honoured on the next request here.
    const preferences = JSON.stringify(parseCompassChoices(prefs.data));
    const revision = !parsed && !audience.location.data && !ignored.data.length && !temporary.length &&
      !outgoing.length && !incoming.length && !muted.length && preferences === JSON.stringify(DEFAULT_CHOICES) ? "initial"
      : createHash("sha256").update(JSON.stringify([
        settings, ignored.data, temporary, outgoing, incoming, muted, preferences, audience.location.data])).digest("hex");
    return { settings, audience, revision, ignored: new Set(ignored.data), suppressed: new Set(temporary) };
  } catch {
    return null;
  }
}

// A second process may commit a withdrawal while this worker hydrates a page,
// verifies its sources or writes a preload. Discard the late result and retire
// any old preload rows before replying. No per-item permission reads.
async function stillAuthorized(
  sc: SupabaseClient, userId: string, revision: string, res: Response, onWithdrawal?: () => void,
) {
  const latest = await feedPrivacy(sc, userId);
  if (latest && typeof latest !== "string" && latest.revision === revision) return true;
  invalidateCompassProfile(userId);
  await invalidateCompassFeed(sc, userId, "audience_changed_during_read");
  if (onWithdrawal) onWithdrawal();
  else sendError(res, "degraded_unavailable", "Recommendations changed. Please try again.");
  return false;
}

const feedQuerySchema = z.object({
  cursor: z.string().optional(),
});

// ── GET /api/compass/feed ─────────────────────────────────────────────────────

router.get("/compass/feed", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const enabled = await isCompassEnabled(sc);
  if (!enabled) {
    res.json({
      sections:  [],
      nextCursor: null,
      fallback:   true,
    });
    return;
  }

  // Check COMPASS_FEED_ENABLED flag
  let feedEnabled = false;
  try {
    const { data } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "COMPASS_FEED_ENABLED")
      .maybeSingle();
    feedEnabled = Boolean((data as any)?.enabled);
  } catch (err) {
    req.log?.warn({ err }, "Compass feed: COMPASS_FEED_ENABLED flag lookup failed — degrading to empty feed");
  }

  if (!feedEnabled) {
    res.json({ sections: [], nextCursor: null, fallback: true });
    return;
  }

  // Check COMPASS_FALLBACK_MODE_ENABLED — proactively return safe fallback
  // before even attempting the full pipeline.
  const fallbackModeOn = await isFallbackModeEnabled(sc);
  if (fallbackModeOn) {
    const profile = await getCompassProfile(sc, user.id).catch((err) => {
      req.log?.warn({ err, userId: user.id }, "Compass feed: profile fetch failed in fallback-mode path — proceeding with null profile");
      return null;
    });
    const result  = await buildFallbackFeed(sc, user.id, profile, "fallback_mode_enabled");
    res.json(result);
    return;
  }

  const parsed = feedQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { cursor } = parsed.data;

  try {
    const cacheBuild = captureCacheBuild(user.id);
    const tzOffset  = tzOffsetForRequest(req);
    const [localHour, privacy] = await Promise.all([
      localHourForRequest(sc, user.id, req), feedPrivacy(sc, user.id),
    ]);
    if (typeof privacy === "string") {
      res.json(safetyOnlyFallback("build_error", privacy));
      return;
    }
    if (!privacy) {
      sendError(res, "degraded_unavailable", "Could not verify recommendation settings.");
      return;
    }
    const settings = privacy.settings;
    const cacheKey  = feedCacheKey("feed", cursor, tzOffset, localHour, privacy.revision);

    // Read-through: return cached payload if still fresh
    const cached = await getCachedFeed<FeedPage>(sc, user.id, cacheKey, "feed");
    if (cached && await currentCompassSources(sc, user.id, cached)) {
      const delivery = await registerPage(sc, user.id, cached, res);
      if (delivery && await stillAuthorized(sc, user.id, privacy.revision, res)) res.json(delivery);
      return;
    }

    const profile = await profileWithCity(sc, user.id, privacy);

    // Apply compass_settings toggles to signals so disabled data sources are
    // not used in the ranking pipeline for this request.
    const rawSignals = defaultSignals(profile, localHour);
    // Gate trip-data signals when user has disabled trip-data personalisation
    if (settings.use_trip_data === false) {
      rawSignals.activeTripNow           = false;
      rawSignals.upcomingTripWithin48h   = false;
      rawSignals.hasFutureTripScheduled  = false;
      rawSignals.activeBooking           = false;
    }
    const signals  = rawSignals;
    const context  = buildCompassContext(profile, signals);
    _lastFeedContext = { hourUtc: signals.hourUtc, contextState: context.contextState };

    // Hydrate candidates, applying settings gates that affect candidate selection:
    //   use_location=false + use_chosen_city=false → skip city-biased fetching
    //   (pass a profile copy with currentCity=null so the hydrator fetches globally)
    const hydrateProfile =
      settings.use_location === false && settings.use_chosen_city === false
        ? { ...profile, currentCity: null as string | null }
        : profile;
    const unread = new Set<string>(), items = await hydrateCompassItems(sc, hydrateProfile, unread, settings.show_buddy_recommendations !== false);

    // Apply type-based candidate gates driven by settings toggles.
    const excludeTypes = new Set<string>();
    if (settings.show_buddy_recommendations === false)  excludeTypes.add("buddy");
    if (settings.show_people_recommendations === false) excludeTypes.add("user");

    // Filter out session-suppressed items (not_now actions written to
    // compass_recent_context.signals.session_suppressed_ids as raw item IDs).
    const candidateItems = items.filter(
      (item) =>
        !privacy.suppressed.has(item.id) &&
        (excludeTypes.size === 0 || !excludeTypes.has(item.type ?? "")),
    );

    const feed = await buildFeed(candidateItems, profile, context, sc, cursor ?? null, {}, unread);
    if (saidNothingUnread(res, feed, unread)) return;
    const enrichedFeed = await registerPage(sc, user.id, feed, res);
    if (!enrichedFeed) return;

    if (!await stillAuthorized(sc, user.id, privacy.revision, res)) return;
    // Write-through: cache the result (fire-and-forget — never blocks response), but not one that lacks what could not be read
    if (unread.size === 0) void setCachedFeed(sc, user.id, cacheBuild, cacheKey, "feed", enrichedFeed);
    res.json({ ...enrichedFeed, ...unreadSources(unread) });
  } catch (err) {
    req.log.error({ err }, "compass/feed: build failed, using fallback");
    const profile = await getCompassProfile(sc, user.id).catch(() => null);
    const result  = await buildFallbackFeed(sc, user.id, profile, "build_error");
    res.json(result);
  }
});

// ── GET /api/compass/feed/section/:section ────────────────────────────────────

router.get("/compass/feed/section/:section", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const { flags, ok: flagsRead } = await getFlagLoad(sc); const enabled = flags.COMPASS_ENABLED ?? false; if (!flagsRead && req.query.check !== undefined) { sendError(res, "degraded_unavailable", "Could not check these recommendations."); return; } // switches that cannot be read are not "off" for a card in view
  if (!enabled) {
    res.json({ section: null, nextCursor: null, fallback: true, compassEnabled: false });
    return;
  }

  const sectionParam = req.params.section as string;
  if (!SECTION_NAMES.includes(sectionParam as SectionName)) {
    sendError(res, "invalid_payload", `Unknown section '${sectionParam}'`);
    return;
  }

  // Proactive fallback-mode check — same gate as the feed endpoint.
  // On flag or error we include safeItems (the safe content set) alongside
  // the section-schema envelope so clients receive actual safe content.
  const fallbackModeOn = await isFallbackModeEnabled(sc);
  if (fallbackModeOn) {
    req.log.info({ userId: user.id }, "compass/feed/section: COMPASS_FALLBACK_MODE_ENABLED, returning section fallback");
    const profile  = await getCompassProfile(sc, user.id).catch(() => null);
    const fallback = await buildFallbackFeed(sc, user.id, profile, "section_fallback_mode_enabled");
    res.json({ section: null, nextCursor: null, fallback: true, compassEnabled: false, safeItems: fallback.safeItems });
    return;
  }

  const parsed = feedQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }
  const { cursor } = parsed.data;

  try {
    const cacheBuild = captureCacheBuild(user.id);
    const sectionTzOffset  = tzOffsetForRequest(req);
    const [sectionLocalHour, privacy] = await Promise.all([
      localHourForRequest(sc, user.id, req), feedPrivacy(sc, user.id),
    ]);
    if (typeof privacy === "string" && req.query.check === undefined) {
      res.json({ section: null, nextCursor: null, fallback: true, compassEnabled: false, safeItems: [] });
      return;
    }
    if (!privacy || typeof privacy === "string") {
      sendError(res, "degraded_unavailable", "Could not verify recommendation settings.");
      return;
    }
    const sectionSettings = privacy.settings; if (req.query.check !== undefined) { await answerCardRecheck(sc, user.id, privacy, flags, sectionParam, req.query.check, res); return; }
    const cacheKey = feedCacheKey(`section:${sectionParam}`, cursor, sectionTzOffset, sectionLocalHour, privacy.revision);

    // Read-through: return cached payload if still fresh
    const cached = await getCachedFeed<FeedPage>(sc, user.id, cacheKey, "section");
    if (cached && await currentCompassSources(sc, user.id, cached)) {
      const delivery = await registerPage(sc, user.id, cached, res, sectionParam);
      if (delivery && await stillAuthorized(sc, user.id, privacy.revision, res)) res.json(delivery);
      return;
    }

    const profile = await profileWithCity(sc, user.id, privacy);

    const sectionRawSignals = defaultSignals(profile, sectionLocalHour);
    if (sectionSettings.use_trip_data === false) {
      sectionRawSignals.activeTripNow          = false;
      sectionRawSignals.upcomingTripWithin48h  = false;
      sectionRawSignals.hasFutureTripScheduled = false;
      sectionRawSignals.activeBooking          = false;
    }
    const signals  = sectionRawSignals;
    const context  = buildCompassContext(profile, signals);

    const sectionHydrateProfile =
      sectionSettings.use_location === false && sectionSettings.use_chosen_city === false
        ? { ...profile, currentCity: null as string | null }
        : profile;
    const unread = new Set<string>(), items = await hydrateCompassItems(sc, sectionHydrateProfile, unread, sectionSettings.show_buddy_recommendations !== false);

    // Apply type-gate and session-suppression filters (same logic as /feed)
    const sectionExcludeTypes = new Set<string>();
    if (sectionSettings.show_buddy_recommendations === false)  sectionExcludeTypes.add("buddy");
    if (sectionSettings.show_people_recommendations === false) sectionExcludeTypes.add("user");
    const candidateItems = items.filter(
      (item) =>
        !privacy.suppressed.has(item.id) &&
        (sectionExcludeTypes.size === 0 || !sectionExcludeTypes.has(item.type ?? "")),
    );

    const result = await buildSection(
      sectionParam as SectionName,
      candidateItems,
      profile,
      context,
      sc,
      cursor ?? null, {}, unread,
    );

    const page = {
      sections: result.section ? [result.section] : [],
      nextCursor: result.nextCursor,
      fallback: false,
      compassEnabled: true, liveReadAt: result.liveReadAt,
    }; if (saidNothingUnread(res, page, unread)) return;
    const response = await registerPage(sc, user.id, page, res, sectionParam);
    if (!response) return;

    if (!await stillAuthorized(sc, user.id, privacy.revision, res)) return;
    // Write-through: cache the result (fire-and-forget), but not one that lacks what could not be read
    if (unread.size === 0) void setCachedFeed(sc, user.id, cacheBuild, cacheKey, "section", response);
    res.json({ ...response, ...unreadSources(unread) });
  } catch (err) {
    // On unhandled error, return section-schema fields + safe fallback content.
    // `section: null` is the consistent fallback signal; `safeItems` carries
    // actual safe content so the client degrades gracefully rather than showing
    // an empty screen.
    req.log.error({ err }, "compass/feed/section: build failed, using fallback");
    const profile  = await getCompassProfile(sc, user.id).catch((profileErr) => {
      req.log?.warn({ err: profileErr, userId: user.id }, "compass/feed/section: fallback profile fetch failed — proceeding with null profile");
      return null;
    });
    const fallback = await buildFallbackFeed(sc, user.id, profile, "section_build_error").catch((fallbackErr) => {
      req.log?.error({ err: fallbackErr, userId: user.id }, "compass/feed/section: fallback feed build itself failed — returning empty safeItems");
      return { safeItems: [] };
    });
    res.json({ section: null, nextCursor: null, fallback: true, safeItems: fallback.safeItems });
  }
});

// ── Front-load query/body schemas ─────────────────────────────────────────────

const networkHintValues = ["wifi", "cellular", "slow", "offline"] as const;
const batteryHintValues = ["normal", "low"] as const;

const frontloadQuerySchema = z.object({
  maxTier: z.literal("0").optional(),
  only: z.literal("feature_flags").optional(),
  network: z.enum(networkHintValues).optional(),
  battery: z.enum(batteryHintValues).optional(),
});

const navigationEventSchema = z.object({
  screen:      z.string().min(1).max(120),
  occurred_at: z.string().datetime().optional(),
  // Optional context hints — recorded for future analytics; not yet consumed by
  // recordNavigationEvent but accepted so client payloads are not rejected.
  event_type:  z.string().max(80).optional(),
  city:        z.string().max(200).optional(),
});

// ── GET /api/compass/frontload ─────────────────────────────────────────────────
// Returns the Tier 0 + Tier 1 (and higher, network-permitting) payload in one
// response so the client can pre-cache the data before the user taps any screen.

router.get("/compass/frontload", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Hints may arrive as query params (preferred) or request headers (e.g. from
  // native clients that set headers before the URL is fully constructed).
  const networkFromHeader = req.headers['x-network-hint'];
  const batteryFromHeader = req.headers['x-battery-hint'];

  const parsed = frontloadQuerySchema.safeParse({
    maxTier: req.query.maxTier,
    only: req.query.only,
    network: req.query.network ?? (typeof networkFromHeader === 'string' ? networkFromHeader : undefined),
    battery: req.query.battery ?? (typeof batteryFromHeader === 'string' ? batteryFromHeader : undefined),
  });
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }

  try {
    // The app root consumes only this capability. Avoid loading any of the
    // viewer's profile, safety, bookings, messages or recommendations for it.
    if (parsed.data.only === "feature_flags") {
      const { flags } = await fetchCompassFlags(sc);
      const builtAt = new Date().toISOString();
      res.json({
        tier0: [{type:"feature_flags", tier:0, cachedAt:builtAt, data:{COMPASS_ENABLED:flags.COMPASS_ENABLED === true}}],
        tier1: [], tier2: [], tier3: [], maxTier: 0, builtAt,
        networkHint: parsed.data.network ?? "wifi", batteryHint: parsed.data.battery ?? "normal",
      });
      return;
    }
    const cacheBuild = captureCacheBuild(user.id);
    const privacy = await feedPrivacy(sc, user.id);
    if (!privacy || typeof privacy === "string") {
      sendError(res, "degraded_unavailable", "Could not verify recommendation settings.");
      return;
    }
    // Tier zero carries current booking and safety state, even on a hot cache.
    const profile = await profileWithCity(sc, user.id, privacy, true);
    const payload = await buildFrontLoadPayload(sc, user.id, cacheBuild, profile, {
      tierZeroOnly: parsed.data.maxTier === "0",
      privacy,
      networkHint: parsed.data.network as NetworkHint | undefined,
      batteryHint: parsed.data.battery as BatteryHint | undefined,
    });
    if (await stillAuthorized(sc, user.id, privacy.revision, res)) res.json(payload);
  } catch (err) {
    req.log.error({ err }, "compass/frontload: build failed");
    sendError(res, "server_not_configured", "Front-load build failed");
  }
});

// ── GET /api/compass/preload-manifest ─────────────────────────────────────────
// Returns the prioritized list of Tier 2 URLs the client should prefetch.

router.get("/compass/preload-manifest", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  try {
    // Derive base URL from the request
    const proto   = req.headers["x-forwarded-proto"] ?? "https";
    const host    = req.headers["x-forwarded-host"] ?? req.headers.host ?? "";
    const baseUrl = `${proto}://${host}`;

    const manifest = await buildPreloadManifest(sc, user.id, baseUrl);
    res.json({ manifest });
  } catch (err) {
    req.log.error({ err }, "compass/preload-manifest: build failed");
    res.json({ manifest: [] });
  }
});

// ── POST /api/compass/frontload/event ─────────────────────────────────────────
// Records a client navigation event to improve future preload ranking.

router.post("/compass/frontload/event", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const parsed = navigationEventSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const occurredAt = parsed.data.occurred_at
    ? new Date(parsed.data.occurred_at)
    : new Date();

  await recordNavigationEvent(sc, user.id, parsed.data.screen, occurredAt);
  res.status(200).json({ ok: true });
});

/* ─────────────────────────────────────────────────────────────────────────
 * PUT /api/compass/me/boost-visibility
 * Body: { enabled: boolean }
 *
 * Persists the "boost my visibility when active" preference.
 * Written to compass_active_user_scores.boost_visibility_enabled.
 * Upserts the row so the preference is honoured even before the first
 * score-compute run.
 * ─────────────────────────────────────────────────────────────────────── */
const boostVisibilitySchema = z.object({ enabled: z.boolean() });

router.put("/compass/me/boost-visibility", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const parsed = boostVisibilitySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", "Body must be { enabled: boolean }");
    return;
  }

  const { error } = await sc
    .from("compass_active_user_scores")
    .upsert(
      { user_id: user.id, boost_visibility_enabled: parsed.data.enabled },
      { onConflict: "user_id" },
    );

  if (error) {
    req.log.warn({ err: error, userId: user.id }, "compass: boost-visibility upsert failed");
    sendError(res, "db_error", "Could not save preference", { exposeDetail: true });
    return;
  }

  res.status(200).json({ ok: true, enabled: parsed.data.enabled });
});

// ── GET /api/compass/why/:recommendationId ────────────────────────────────────
// Returns a human-readable "Why am I seeing this?" string for a recommendation.
// The recommendationId is the opaque base64url token produced by
// CompassExplanationEngine.encodeRecommendationToken (attached to each FeedItem).
//
// Data-source note: This endpoint uses `compass_served_recommendations` (migration
// 0055) as the authoritative Phase 5 registry of served items and their explanation
// keys. `compass_served_recommendations` is distinct from `compass_recommendation_scores`
// (migration 0052), which is a Phase 2 debug log of per-viewer scoring components.
// Using the served-recommendations table ensures the /why lookup is tied to an actual
// delivery event and carries the correct explanation_key for the rendered feed position,
// rather than a raw score snapshot that may have been computed without final section
// assignment or category-weight adjustments.

router.get("/compass/why/:recommendationId", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const { recommendationId } = req.params;
  if (!recommendationId || typeof recommendationId !== "string") {
    sendError(res, "invalid_payload", "Missing recommendationId");
    return;
  }

  // Step 1: Verify HMAC signature — proves token was issued by this server.
  // Forged or tampered tokens return null before any DB access.
  const token = decodeRecommendationToken(recommendationId);
  if (!token || token.userId !== user.id) {
    res.json({ explanation: "Recommendation not found or not available for your account." });
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    // Service client unavailable — return generic rather than accepting client data
    res.json({ explanation: "Based on your travel preferences and recent activity." });
    return;
  }

  try {
    // Step 2: Authoritative DB lookup — recommendation must have been served via the feed.
    // The feed route pre-registers all served recommendations in compass_served_recommendations.
    // If the row doesn't exist, the recommendation was never served to this user.
    // This read IS the authorization: only a recommendation this server
    // actually served to THIS user has a row here. supabase-js resolves on a
    // DB error, so an unreadable compass_served_recommendations returns the
    // same `null` an unserved recommendation does — the denial below is the
    // right outcome either way (never serve an explanation we cannot attribute),
    // but without observing `error` the outage is invisible and looks like a
    // flood of users asking about recommendations they were never served.
    const { data: row, error: rowErr } = await sc
      .from("compass_served_recommendations")
      .select("explanation_key, ranking_factors, item_id, item_type, revoked_at")
      .eq("recommendation_id", recommendationId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (rowErr) {
      req.log?.warn({ err: rowErr, userId: user.id }, "compass/why: served-recommendation lookup unavailable; denying");
      res.json({ explanation: "Recommendation not found or not available for your account." });
      return;
    }

    if (!row || row.revoked_at != null || (row.item_id != null && row.item_id !== token.itemId)
        || (row.item_type != null && row.item_type !== token.itemType)) {
      res.json({ explanation: "Recommendation not found or not available for your account." });
      return;
    }

    // Step 3: Record the lookup timestamp (non-blocking)
    sc.from("compass_served_recommendations")
      .upsert(
        { recommendation_id: recommendationId, user_id: user.id, explanation_looked_up_at: new Date().toISOString() },
        { onConflict: "recommendation_id" },
      )
      .then(() => {}, () => {});

    // Step 4: Resolve explanation from the *stored* key (not from client-provided token)
    const explanationKey = (row as any).explanation_key as string;

    const profile = await getCompassProfile(sc, user.id).catch(() => null);
    const city = profile?.currentCity ?? null;

    const templateExplanation = await resolveExplanation(explanationKey, sc, city);

    // Phase 7 — factor-grounded explanation. When the served row carries a
    // ranking snapshot, the "Why this?" text is generated from the ACTUAL
    // ranking factors (never model-invented). Sensitive explanation keys stay
    // on the generic template and expose no factors (privacy rule).
    if (!isSensitiveKey(explanationKey)) {
      const snapshot = (row as any).ranking_factors as {
        compassMatch?: number | null;
        communityScore?: number | null;
        factors?: { key: string; label: string; weight: number; detail?: string }[];
        algorithmVersion?: string | null;
      } | null;
      if (snapshot && Array.isArray(snapshot.factors)) {
        const grounded = buildWhyThisText(snapshot.factors as any);
        res.json({
          explanation:    grounded ?? templateExplanation,
          // Same sensitive-key policy as the sentence: never leak
          // moderation/safety factors through the raw payload.
          factors:        presentableFactors(snapshot.factors as any).slice(0, 5),
          compassMatch:   snapshot.compassMatch   ?? null,
          communityScore: snapshot.communityScore ?? null,
          // §18 — the algorithm that produced this pick, as STORED with it.
          // Read back from the row, never from the current constant: a
          // recommendation served by an older rule set must not claim the
          // current one. Null for rows written before the stamp existed.
          algorithmVersion: snapshot.algorithmVersion ?? null,
        });
        return;
      }
    }

    res.json({ explanation: templateExplanation });
  } catch (err) {
    req.log.error({ err }, "compass/why: resolution failed");
    res.json({ explanation: "Based on your travel preferences and recent activity." });
  }
});

// ── POST /api/compass/ask ─────────────────────────────────────────────────────
// Phase-1 conversational Compass endpoint.
//
// Changes from the legacy handler:
//   • Real multi-turn history via compass_conversations + compass_conversation_messages
//   • Actual LLM call (gpt-5-mini) with full history + context block — no string templates
//   • Intent classifier decides routing: "itinerary" at ≥0.6 confidence takes the
//     itinerary branch; everything else takes the conversation/tool loop
//   • Dynamic quick-actions proposed by the model, validated against a server-side whitelist
//   • Versioned system prompt (COMPASS_ASK_PROMPT_VERSION logged per request)
//   • Honest fallbacks — no canned fake recommendations on any error path
//   • Opt-in SSE streaming via body.stream=true
//
// Deprecated: body.conversationContext is accepted but ignored when conversationId is present.
// Deprecated: body.mode — replaced by classifier-derived intent routing.

// CCL-09: the twelve are declared ONCE, in lib/compassDecisionActions.ts, where
// the decision → action mapping is pinned against them. A second copy here is
// what let "no enum value added" go unmeasured.
const ALLOWED_QUICK_ACTION_TYPES = new Set<string>(COMPASS_QUICK_ACTION_TYPES);

const HONEST_FALLBACK_MESSAGE =
  "Compass AI assistant is temporarily unavailable. Please try again shortly.";

/**
 * Shown when the tool-calling loop found results but both the forced-final
 * round and the summarise re-prompt returned empty content. Distinct from
 * HONEST_FALLBACK_MESSAGE (which implies a server outage) — here the model
 * responded but produced no text, so the phrasing is gentler.
 */
const SUMMARISE_EMPTY_FALLBACK_MESSAGE =
  "I found some results but had trouble putting them into words. Try asking again.";

/**
 * Injected as a system message when the intent classifier decides "itinerary"
 * (confidence ≥ 0.6). Steers the model into the structured itinerary payload
 * path already defined in COMPASS_ASK_PROMPT (payload type "itinerary" —
 * destination + days). All other intents take the normal conversation/tool loop.
 */
const ITINERARY_INTENT_DIRECTIVE =
  'The user is asking for an itinerary. Build a day-by-day plan and set payload to the "itinerary" type from the response format (destination + days, each day with a label and highlights). Use tools first when you need real places to ground the plan.';

const askBodySchema = z.object({
  /** Sensing §8 intent mode (lib/intentModes): right_now · tonight · explore · quiet · social · high_energy · nearby · trip. Validated THERE; off-vocabulary ⇒ no mode. */
  intentMode: z.string().max(40).optional(),
  prompt:              z.string().min(1).max(1000),
  city:                z.string().max(80).optional(),
  /** Device context is distinct from an explicitly selected destination. */
  currentCity:         z.string().max(80).optional(),
  conversationId:      z.string().uuid().optional(),
  /** compass-phase1-spec §1 `trip_id`: the trip this conversation is about.
   *  Recorded on a NEW conversation only where migration 2996 is applied. */
  tripId:              z.string().uuid().optional(),
  /** Phase 6: circle context — circle memories are only injected when this is
   *  set AND the caller is a verified member of that circle. */
  circleOwnerId:       z.string().uuid().optional(),
  /** @deprecated accepted but ignored when conversationId is present */
  conversationContext: z.string().max(600).optional(),
  /** §32: a media item the traveler is asking about. When set, structured media
   *  context (entity refs + viewer-permitted intel) is packaged by
   *  CompassMediaContext and appended to the context block — never a raw string.
   *  Additive: absent ⇒ chat is unchanged. */
  mediaId:             z.string().uuid().optional(),
  /** S39: the caller's OWN current coarse sensing zone(s) — the spatial-bucket
   *  label its capture module stamps on its contributions, never a coordinate.
   *  Present only while on-device capture is running. The route asks the
   *  publication store for these zones' k-gated presence aggregate behind the
   *  `surface` scope and `sensing_presence_context_enabled`; absent ⇒ no read. */
  sensingZoneIds:      z.array(z.string().min(1).max(64)).max(5).optional(),
  stream:              z.boolean().default(false),
});

function _parseModelResponse(raw: string): {
  message:      string;
  payload:      Record<string, unknown> | null;
  quickActions: Array<{ label: string; actionType: string; params?: Record<string, unknown> }>;
} {
  const cleaned = raw.trim().replace(/^```(?:json)?\n?/m, "").replace(/\n?```$/m, "");
  try {
    const p = JSON.parse(cleaned);
    const message =
      typeof p.message === "string" ? p.message.slice(0, 2000) : raw.slice(0, 2000);
    const payload =
      p.payload && typeof p.payload === "object" && !Array.isArray(p.payload)
        ? (p.payload as Record<string, unknown>)
        : null;
    const rawActions = Array.isArray(p.quickActions) ? p.quickActions : [];
    const quickActions = rawActions
      .filter((a: any) =>
        typeof a.label === "string" && ALLOWED_QUICK_ACTION_TYPES.has(a.actionType))
      .slice(0, 4)
      .map((a: any) => ({
        label:      String(a.label).replace(/<\/?portava:ugc>/gi, "").slice(0, 60),
        actionType: String(a.actionType),
        ...(a.params && typeof a.params === "object"
          ? { params: a.params as Record<string, unknown> }
          : {}),
      }));
    return { message, payload, quickActions };
  } catch {
    // Not JSON — treat entire response as plain message
    return { message: raw.slice(0, 2000), payload: null, quickActions: [] };
  }
}

// ── Phase 4: tool-calling loop ────────────────────────────────────────────────
// The model requests tools, the server executes them (privacy-guarded), the
// result is fed back, and the loop iterates until the model produces a final
// answer or the round budget is exhausted. Candidates stay tool-sourced.

const MAX_TOOL_ROUNDS = 5;

/**
 * Safeguard for the "silent reply" failure mode: when gpt-5-mini ends a
 * tool-calling sequence without producing text on the forced-final round,
 * re-prompt once with an explicit summarise instruction so the client always
 * receives a visible reply.
 *
 * Called only when `finalRaw === ""` after the loop exits. Non-fatal: returns
 * `""` if the re-prompt also fails, so the caller can still emit a graceful
 * fallback rather than crash.
 */
const SUMMARISE_PROMPT =
  "Based on what you just found, please give a direct, helpful reply to the traveler. Be concise.";

async function summariseFallback(
  convo:    any[],
  log:      { warn: (o: object, m: string) => void },
  userId:   string,
  onDelta: ((delta: string) => void) | undefined,
  signal: AbortSignal | undefined,
  budget: CompassReasoningBudget,
): Promise<string> {
  log.warn(
    { userId },
    "compass/ask: empty final turn — re-prompting with summarise instruction",
  );
  const opts = {
    model:                 providerModel("openai", "gpt-5-mini"),
    max_completion_tokens: 3000,
    response_format: { type: "json_object" as const },
    // Low reasoning effort: this is a text-only re-prompt after the model
    // already reasoned through tool calls in the previous round. At default
    // reasoning effort, gpt-5-mini can spend its entire completion-token
    // budget on hidden reasoning tokens and return empty visible content —
    // the exact "empty final turn" case this function exists to recover
    // from. "low" leaves enough budget for actual output text.
    reasoning_effort:      "low" as const,
    messages: [
      ...convo,
      { role: "user", content: SUMMARISE_PROMPT },
    ],
    // No tools — text-only summarise turn.
  };
  try {
    if (onDelta) {
      const streamed = await budget.run((roundSignal, timeoutMs) => streamModelRound(opts as any, onDelta, roundSignal, timeoutMs));
      return streamed.content;
    }
    const completion = await budget.run((roundSignal, timeoutMs) => getOpenAI().chat.completions.create(opts as any, { timeout: timeoutMs, maxRetries: 0, signal: roundSignal }));
    const msg = (completion as any).choices?.[0]?.message;
    return String(msg?.content ?? "");
  } catch (err) {
    // A client disconnect during the summarise round must still abort the
    // request and suppress persistence — rethrow so the SSE handler sees it.
    if (err instanceof ClientDisconnectedError || err instanceof CompassReasoningTimeout || signal?.aborted) throw err;
    return "";
  }
}

/**
 * Thrown when the SSE client disconnects mid-answer. The upstream OpenAI
 * stream is aborted (no further token spend) and NOTHING is persisted —
 * a partial answer must never land in compass_conversation_messages.
 */
export class ClientDisconnectedError extends Error {
  constructor() { super("client_disconnected"); this.name = "ClientDisconnectedError"; }
}

interface ToolLoopOutcome {
  finalRaw:  string;
  toolLog:   ToolExecution[];
  proposals: AddToTripProposal[];
}

/**
 * Run one streamed model round, forwarding content deltas via onDelta.
 * Returns the reconstructed assistant message (content + tool_calls).
 *
 * Content deltas are forwarded live ONLY while no tool-call delta has been
 * seen in this round — in practice the model emits either tool calls or
 * content, and tool-call deltas arrive first when present, so a tool round
 * stays invisible to the SSE client while a final answer streams token-by-token.
 */
async function streamModelRound(
  opts:    Record<string, unknown>,
  onDelta: (delta: string) => void,
  /** Aborts the upstream OpenAI stream (e.g. on client disconnect). */
  signal?: AbortSignal,
  timeoutMs = 25_000,
): Promise<{ content: string; toolCalls: any[] }> {
  const streamResp = await getOpenAI().chat.completions.create(
    {
      ...opts,
      stream: true,
    } as any,
    { signal, timeout: timeoutMs, maxRetries: 0 },
  );

  let content = "";
  const toolCallsByIndex = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();

  for await (const chunk of streamResp as any) {
    // Belt-and-braces: the SDK's { signal } already aborts the underlying
    // request, but mocks / older transports may keep yielding — bail out
    // explicitly so an aborted round never completes.
    if (signal?.aborted) throw signal.reason ?? new ClientDisconnectedError();
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;

    for (const tc of (delta.tool_calls ?? []) as any[]) {
      const idx = tc.index ?? 0;
      const existing = toolCallsByIndex.get(idx) ?? { id: "", type: "function", function: { name: "", arguments: "" } };
      if (tc.id) existing.id = tc.id;
      if (tc.function?.name) existing.function.name += tc.function.name;
      if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
      toolCallsByIndex.set(idx, existing);
    }

    const text: string = delta.content ?? "";
    if (text) {
      content += text;
      // Suppress live emission once any tool-call delta has appeared —
      // tool rounds must stay invisible to streaming clients.
      if (toolCallsByIndex.size === 0) onDelta(text);
    }
  }

  const toolCalls = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => tc);
  return { content, toolCalls };
}

async function runToolCallingLoop(
  sc:       SupabaseClient,
  userId:   string,
  profile:  Awaited<ReturnType<typeof getCompassProfile>> | null,
  messages: Array<Record<string, unknown>>,
  log:      { info: (o: object, m: string) => void; warn: (o: object, m: string) => void },
  /** When set, model rounds are streamed and final-answer content deltas are
   *  forwarded live (tool rounds stay silent). Used by the SSE branch. */
  onDelta?: (delta: string) => void,
  /** Aborts model calls when the SSE client disconnects mid-answer. */
  signal?:  AbortSignal,
  itinerary?: { prompt: string; city?: string; followUp: boolean },
  reasoning = compassReasoningPolicy(null, false),
  budget = new CompassReasoningBudget(Date.now(), signal),
): Promise<ToolLoopOutcome> {
  if (signal?.aborted) throw new ClientDisconnectedError();
  budget.check();
  const convo: any[] = [...messages];
  const toolLog: ToolExecution[] = trackPartialToolLog<ToolExecution>(messages); // H266: readable by the caller if a model call below throws
  const proposals: AddToTripProposal[] = [];

  let seededSearch: { city: string; result: unknown } | null = null;
  const emptyCity = (value: unknown) => {
    const row = value as { catalogEmpty?: boolean; liveListings?: unknown[] };
    return row?.catalogEmpty === true && !row.liveListings?.length;
  };
  if (itinerary) {
    const city = requestedItineraryCity(itinerary.prompt, undefined, itinerary.city);
    // A standalone template cannot see earlier destinations, constraints or
    // corrections. Follow-ups must reach the model with the full conversation.
    const outline = itinerary.followUp ? null : itineraryOutline(itinerary.prompt, city);
    if (outline?.payload === null) return { finalRaw: JSON.stringify(outline), toolLog, proposals };
    if (outline && city) {
      // The short, explicit plan needs this authorized city search either way.
      // Do it directly, and preserve the actual result for a richer model answer.
      const args = { city };
      const result = await executeCompassTool(sc, userId, profile as any, "search_places", args);
      toolLog.push({ name: "search_places", arguments: args, result });
      if (emptyCity(result)) return { finalRaw: JSON.stringify(outline), toolLog, proposals };
      seededSearch = { city, result };
      convo.push({ role: "assistant", content: null, tool_calls: [{ id: "itinerary_city_places", type: "function", function: { name: "search_places", arguments: JSON.stringify(args) } }] });
      convo.push({ role: "tool", tool_call_id: "itinerary_city_places", content: JSON.stringify(result) });
    }
  }
  let endSearch = false;
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    if (signal?.aborted) throw new ClientDisconnectedError();
    budget.check();
    const forceFinal = endSearch || round === MAX_TOOL_ROUNDS || budget.shouldFinish();
    const requestOpts = {
      ...reasoning,
      messages: convo,
      ...(forceFinal
        ? {}
        : { tools: COMPASS_TOOL_DEFINITIONS as any, tool_choice: "auto" as const }),
    };

    let msg: any;
    let toolCalls: any[];
    if (onDelta) {
      const streamed = await budget.run((roundSignal, timeoutMs) => streamModelRound(requestOpts, onDelta, roundSignal, timeoutMs));
      toolCalls = streamed.toolCalls;
      msg = {
        role: "assistant",
        content: streamed.content || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      };
    } else {
      const completion = await budget.run((roundSignal, timeoutMs) => getOpenAI().chat.completions.create(requestOpts as any, { timeout: timeoutMs, maxRetries: 0, signal: roundSignal }));
      msg = (completion as any).choices?.[0]?.message;
      toolCalls = msg?.tool_calls ?? [];
    }

    if (!toolCalls.length || forceFinal) {
      let finalRaw = String(msg?.content ?? "");
      // Safeguard: when the model ends a tool-calling sequence without any
      // closing text (common with gpt-5-mini after heavy tool rounds), re-prompt
      // once with an explicit summarise instruction so the client always receives
      // a visible reply — never a silent empty message.
      if (!finalRaw) {
        finalRaw = await summariseFallback(convo, log, userId, onDelta, signal, budget);
      }
      return { finalRaw, toolLog, proposals };
    }

    convo.push(msg);
    for (const tc of toolCalls) {
      budget.check();
      const name = tc?.function?.name ?? "unknown";
      let args: Record<string, unknown> = {};
      try {
        const parsedArgs: unknown = JSON.parse(tc?.function?.arguments ?? "{}");
        if (parsedArgs === null || typeof parsedArgs !== "object" || Array.isArray(parsedArgs)) throw new Error("not_object");
        args = parsedArgs as Record<string, unknown>;
      } catch {
        // Repairable model error; never execute an action with guessed arguments.
        convo.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ error: "Tool arguments must be a valid JSON object. Correct them before retrying." }) });
        continue;
      }

      const requestedCity = itinerary && name === "search_places" ? requestedItineraryCity(itinerary.prompt, args.city, itinerary.city) : undefined;
      if (requestedCity) args.city = requestedCity;
      if (endSearch && name === "search_places") {
        convo.push({ role: "tool", tool_call_id: tc.id, content: "City-wide search already returned no matching places." });
        continue;
      }
      const repeatedCitySearch = name === "search_places" && seededSearch && args.city === seededSearch.city && Object.keys(args).length === 1;
      let result = repeatedCitySearch ? seededSearch!.result : await executeCompassTool(sc, userId, profile as any, name, args);
      const proposed = (result as { proposal?: AddToTripProposal } | null)?.proposal;
      if (name === "add_to_trip" && proposed?.proposalId) {
        // Every call still goes through current authorization. Repeated model
        // calls for the same canonical item/day share one confirmation card.
        const existing = proposals.find(p => p.tripId === proposed.tripId && p.placeId === proposed.placeId
          && p.dayDate === proposed.dayDate && (p.placeId !== null || (p.title === proposed.title && p.category === proposed.category)));
        if (existing) result = { ...(result as Record<string, unknown>), proposal: existing };
        else proposals.push(proposed);
      }
      if (!repeatedCitySearch) toolLog.push({ name, arguments: args, result });
      if (itinerary && name === "search_places") {
        if (emptyCity(result) && requestedCity && typeof args.query === "string" && args.query.trim()) {
          const broadArgs = { city: requestedCity };
          result = await executeCompassTool(sc, userId, profile as any, name, broadArgs);
          toolLog.push({ name, arguments: broadArgs, result });
        }
        if (emptyCity(result) && !toolLog.some(tool => {
          const row = tool.result as { candidates?: unknown[]; liveListings?: unknown[] };
          return (tool.name === "search_places" || tool.name === "search_events") && (row?.candidates?.length || row?.liveListings?.length);
        })) {
          const outline = itinerary.followUp ? null : itineraryOutline(itinerary.prompt, requestedCity);
          if (outline && toolCalls.length === 1) return { finalRaw: JSON.stringify(outline), toolLog, proposals };
          endSearch = true;
        }
      }
      log.info({ userId, tool: name }, "compass/ask: tool executed");
      convo.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(result) });
    }
    if (endSearch) convo.push({ role: "system", content: "The available place searches are exhausted. In the traveler’s language, offer a useful generic day-by-day itinerary honoring all their stated constraints. Do not invent venues, hours or prices. If the destination or duration is missing, clarify it instead of assuming the phone’s city or one day. No further tools are needed." });
  }
  // Unreachable, but keeps TS happy.
  return { finalRaw: "", toolLog, proposals };
}

/**
 * Sensing `:148` output boundary — read the answer back against the confidence
 * band of the turn's inputs before publishing it.
 *
 * S79: "its inputs" is BOTH halves, and it used to be one. The tool log was the
 * whole band, so a turn in which the model called no tool was checked against
 * nothing: `truthClass` was null and the two truth-class triggers could not
 * fire, leaving the answer constrained by prompt text alone. `contextEvidence`
 * is the live claims this turn put IN THE PROMPT
 * (`compass/CompassLiveClaimContext`), folded in fail-weak, so the checker now
 * has a band to convict against even on a tool-less turn.
 *
 * Called on both the streamed and the non-streamed branch, with the same tool
 * log and the same context band, so the two cannot drift. See
 * `compass/CompassGroundingEnvelope.ts` for why a refusal appends rather than
 * replaces, and for what it deliberately does not police.
 */
function groundCompassAnswer(
  message: string,
  toolLog: ToolExecution[],
  contextEvidence: GroundingEvidence = EMPTY_GROUNDING_EVIDENCE,
): GroundingResult {
  return enforceCompassGroundingEnvelope(
    message,
    mergeGroundingEvidence(readGroundingEvidence(toolLog.map((t) => t.result)), contextEvidence),
  );
}

/** Truncate tool results so the persisted payload stays bounded. */
function _boundedToolLog(toolLog: ToolExecution[]): Array<Record<string, unknown>> {
  return toolLog.map((t) => {
    let resultJson = "";
    try { resultJson = JSON.stringify(t.result); } catch { resultJson = "\"<unserializable>\""; }
    const truncated = resultJson.length > 4000;
    return {
      name:      t.name,
      arguments: t.arguments,
      result:    truncated ? { truncated: true, preview: resultJson.slice(0, 4000) } : t.result,
    };
  });
}

router.post("/compass/ask", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  // ONE clock read for the turn (splitClockGuard): every "now" below derives
  // from it, so the media context, the kernel and the opportunity window
  // cannot disagree about the time by a tick.
  const turnNowMs = Date.now();

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // ── Feature-flag gate ─────────────────────────────────────────────────────
  const compassEnabled = await isCompassEnabled(sc).catch(() => false);
  if (!compassEnabled) {
    req.log.info({ userId: user.id }, "compass/ask: COMPASS_ENABLED=false");
    res.json({
      conversationId: null,
      message:        HONEST_FALLBACK_MESSAGE,
      payload:        null,
      quickActions:   [],
      promptVersion:  COMPASS_ASK_PROMPT_VERSION,
      fallback:       true,
      fallbackReason: "compass_disabled",
    });
    return;
  }

  const parsed = askBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid request");
    return;
  }
  const { prompt, city, currentCity, conversationId: incomingConvId, tripId, circleOwnerId, mediaId, stream, intentMode, sensingZoneIds } = parsed.data;

  // ── Conversation resolve ──────────────────────────────────────────────────
  let conversationId: string;
  try {
    conversationId = await getOrCreateConversation(sc, user.id, incomingConvId, { tripId: tripId ?? null });
  } catch (err) {
    req.log.error({ err, userId: user.id }, "compass/ask: conversation resolve failed");
    res.json({
      conversationId: null,
      message:        HONEST_FALLBACK_MESSAGE,
      payload:        null,
      quickActions:   [],
      promptVersion:  COMPASS_ASK_PROMPT_VERSION,
      fallback:       true,
      fallbackReason: "conversation_error",
    });
    return;
  }

  // ── History load ──────────────────────────────────────────────────────────
  let history: Awaited<ReturnType<typeof loadHistory>> = [];
  let historyUnavailable = false;
  try {
    history = await loadHistory(sc, conversationId);
  } catch {
    historyUnavailable = true;
  }

  // ── The layover, read BEFORE anything calls a model (census-compass §50, §51, §53, §57; CL-02) ──
  // Lead rulings L3-FC-3 / L3-FC-2 / L-CL02a (2026-10-07/08). A traveller in a
  // live layover is answered against the ONE certified LayoverSnapshot
  // (services/airport/LayoverSnapshot) and no model is asked at all — the intent
  // classifier included, which is why this read comes before it. Three states
  // besides "no live layover" (silent):
  //   - a live layover, whatever its verdict — the explicit yes included
  //     (L-CL02a: the yes path answers exactly like the not-yes path; no
  //     question-scope vocabulary keeps the model for "unrelated" questions):
  //     EVERY question gets the certified text and the airport facts
  //     (layoverQuestionScope `certifiedLayoverAnswerWithFacts`, which says
  //     "allows leaving" only when `certifiedLeavingAllowed` holds);
  //   - a live layover whose verdict could not be computed (its airport profile
  //     unreadable): every question gets the retryable "can't check" sentence;
  //   - the session store itself unreadable (or the read threw): nobody knows if
  //     this is a layover, so only a question outside the airside allowlist is
  //     refused (L3-FC-2); an airside one proceeds.
  let liveLayover: LayoverSnapshot | null = null;
  let layoverUnreadableReason: string | null = null; // L3-FC-2: nobody could tell whether this traveller is on a layover
  let layoverVerdictUnreadable = false; // L3-FC-3: a live layover whose certified verdict could not be computed
  try {
    const snap = await certifiedLayoverSnapshot(sc, user.id, { clockLive: true }); // L-CL02c: status-live OR departure still ahead
    if (snap.ok) liveLayover = snap.snapshot;
    else if (snap.reason === "airport_profiles_unreadable" || snap.reason === "layover_verdict_uncomputable") layoverVerdictUnreadable = true;
    else if (isDegradedRefusal(snap.reason)) layoverUnreadableReason = snap.reason;
  } catch { layoverUnreadableReason = "layover_sessions_unreadable"; /* a throw is a read nobody completed (L3-FC-2) */ }

  if (layoverVerdictUnreadable || (layoverUnreadableReason !== null && !isAirsideLayoverQuestion(prompt))) {
    try { await appendMessage(sc, conversationId, "user", prompt); } catch { /* */ }
    appendSystemEvent(sc, conversationId, "assistant_unavailable", { fallbackReason: "layover_state_unreadable" }).catch(() => {});
    const refusal = {
      conversationId,
      message: layoverVerdictUnreadable ? LAYOVER_VERDICT_UNREADABLE_MESSAGE : LAYOVER_STATE_UNREADABLE_MESSAGE,
      payload: null, quickActions: [], pendingProposals: [], uiBlocks: [],
      promptVersion: COMPASS_ASK_PROMPT_VERSION, fallback: true, fallbackReason: "layover_state_unreadable", retryable: true,
    };
    if (stream) {
      res.setHeader("Content-Type",  "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform"); res.setHeader("X-Accel-Buffering", "no");
      res.setHeader("Connection",    "keep-alive");
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ error: true, ...refusal })}\n\n`);
      res.end();
      return;
    }
    res.json(refusal);
    return;
  }
  if (liveLayover !== null) {
    const message = certifiedLayoverAnswerWithFacts(liveLayover);
    const meta = { droppedInventedIds: 0, groundingViolations: [] as string[], toolsUsed: [] as string[], layoverAnswer: "certified_only" };
    try {
      await appendMessage(sc, conversationId, "user", prompt);
      await appendMessage(sc, conversationId, "assistant", message, { layoverAnswer: "certified_only" }, COMPASS_ASK_PROMPT_VERSION);
      await touchConversation(sc, conversationId);
    } catch { /* non-fatal */ }
    if (stream) {
      res.setHeader("Content-Type",  "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform"); res.setHeader("X-Accel-Buffering", "no");
      res.setHeader("Connection",    "keep-alive");
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ delta: message })}\n\n`);
      res.write(`data: ${JSON.stringify({ done: true, conversationId, message, promptVersion: COMPASS_ASK_PROMPT_VERSION, payload: null, quickActions: [], pendingProposals: [], uiBlocks: [], meta, intent: null })}\n\n`);
      res.end();
      return;
    }
    res.json({ conversationId, message, payload: null, quickActions: [], pendingProposals: [], uiBlocks: [], meta, promptVersion: COMPASS_ASK_PROMPT_VERSION, intent: null });
    return;
  }
  // Past this point there is no live layover (L-CL02a): the model's prose is
  // never published to a traveller on one, so it needs no layover boundary.

  if (historyUnavailable) {
    // Certified layover answers above do not need conversation history. For a
    // model turn, keep the same conversation for retry instead of forgetting
    // the user's constraints and guessing what a follow-up refers to.
    res.json({ conversationId, message: "I couldn't load our earlier conversation. Please retry so I can keep your plans and preferences in context.",
      payload: null, quickActions: [], pendingProposals: [], uiBlocks: [],
      promptVersion: COMPASS_ASK_PROMPT_VERSION, fallback: true, fallbackReason: "history_unavailable", retryable: true });
    return;
  }

  // ── Intent classification (classifier decides) ────────────────────────────
  // Promoted out of shadow mode: "itinerary" at ≥0.6 confidence takes the
  // itinerary branch (structured day-by-day payload); everything else —
  // including classifier null/error/low confidence — falls through to the
  // normal conversation/tool loop.
  //
  // The classifier is given the last two turns as well as the new message, per
  // compass-phase1-spec.md §2 ("input = last user message + last 2 turns").
  // `history` is already loaded above and was previously not passed, which left
  // the router resolving a pronoun with no antecedent — the standing evaluation
  // set's "What did you mean?" and "Which one is closer?" are exactly that case.
  const planningPrompt = itineraryPromptForTurn(prompt, modelTurns(history));
  const refusal = await refuseExplicitTripAdd(sc, user.id, planningPrompt);
  if (refusal) {
    try {
      await appendMessage(sc, conversationId, "user", prompt);
      await appendMessage(sc, conversationId, "assistant", refusal.message, undefined, COMPASS_ASK_PROMPT_VERSION);
      await touchConversation(sc, conversationId);
    } catch { /* The answer remains available if conversation history cannot be updated. */ }
    const answer = {
      conversationId, message: refusal.message, promptVersion: COMPASS_ASK_PROMPT_VERSION, payload: null,
      quickActions: [], pendingProposals: [], uiBlocks: [], intent: null,
      meta: { toolsUsed: [], groundingViolations: [], droppedInventedIds: 0, actionOutcome: refusal.reason },
      ...(refusal.retryable ? { fallback: true, fallbackReason: refusal.reason } : {}),
    };
    if (stream) {
      res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
      res.end(`data: ${JSON.stringify({ done: true, ...answer })}\n\n`);
    } else res.json(answer);
    return;
  }
  // Context reads below do not depend on intent. Start classification now and
  // join it when constructing the provider messages, after the layover gate.
  const classification = classifyIntent(prompt, modelTurns(history).slice(-CLASSIFIER_CONTEXT_TURNS)).catch(() => null);

  // ── Action intent (Phase 4) ───────────────────────────────────────────────
  // Actions no longer short-circuit: the tool-calling loop lets the model
  // PROPOSE actions via add_to_trip (never execute — the user must confirm).
  // The classified intent is still logged and returned for observability.

  // ── Build context block ───────────────────────────────────────────────────
  const effectiveCity = city?.trim() ?? "";
  let locationCtx: Awaited<ReturnType<typeof buildLocationCompassContext>> | null = null;
  let weatherBrief:          string   | null = null;
  let followedHashtagSlugs:  string[]        = [];
  let topItemsContext:        string[]        = [];
  /** Place ids among the top items — the subjects the shared context kernel is assembled for. */
  let topPlaceIds:            string[]        = [];
  /**
   * S79 — the same subjects PAIRED WITH THE NAME the model will write. The
   * kernel keys on the opaque id, but `CompassGroundingEnvelope` binds a
   * sentence to a subject by name, so a band carried under an id could never be
   * attached to the prose that mentions the place.
   */
  let topSubjects:            LiveClaimSubject[] = [];
  /** S79 — the band of the live claims this turn put in the prompt. */
  let liveClaimEvidence:      GroundingEvidence  = EMPTY_GROUNDING_EVIDENCE;
  let structuredLines:        string[]        = [];
  let modeWeightingLines:     string[]        = [];
  forgetReleasedScopes(); // the answer is stored in the conversation, so its live claims are not from a remembered release: also before each live read below, because other requests fill the memory again
  try { locationCtx = await buildLocationCompassContext(auth.client, user.id); } catch { /* */ }

  const wxCity = effectiveCity || locationCtx?.currentCity || currentCity || null;
  if (wxCity) {
    try { const wx = await getWeatherForAsk(wxCity); weatherBrief = wx?.briefSummary ?? null; }
    catch { /* non-fatal */ }
  }

  try {
    const { data: followRows } = await sc
      .from("user_hashtag_follows")
      .select("hashtags(slug)")
      .eq("user_id", user.id)
      .limit(15);
    followedHashtagSlugs = ((followRows ?? []) as any[])
      .map((r: any) => r.hashtags?.slug)
      .filter(Boolean) as string[];
  } catch { /* non-fatal */ }

  // Compass pipeline items — injected as named context for the LLM to reference.
  try {
    const { profile, safeReturn } = await profileWithSafeReturn(sc, user.id);
    const effProfile = effectiveCity ? { ...profile, currentCity: effectiveCity } : profile;
    const signals    = defaultSignals(effProfile, await localHourForRequest(sc, user.id, req));
    const ctx        = buildCompassContext(effProfile, signals);
    const rawItems   = offeredNow(safeReturn, await hydrateCompassItems(sc, effProfile), (item) => item).rows;
    const { section: feedSection } = await buildSection("for_you", rawItems, effProfile, ctx, sc);
    // The kernel's subjects are canonical place ids (the id the live layer keys
    // on), not the feed's `place:<id>` item keys.
    topPlaceIds = feedSection.items
      .slice(0, 5)
      .map((itm: any) => (itm.item ?? {}) as Record<string, unknown>)
      .filter((d) => d.type === "place")
      .map((d) => String((d.data as Record<string, unknown> | null)?.id ?? String(d.id ?? "").replace(/^place:/, "")))
      .filter((id) => id.length > 0);
    // The name here is the RAW title, not the UGC-wrapped one: it is used to
    // match the model's prose, and the model writes the title without the
    // wrapper. The wrapper is applied where the name reaches the PROMPT.
    topSubjects = feedSection.items
      .slice(0, 5)
      .map((itm: any) => (itm.item ?? {}) as Record<string, unknown>)
      .filter((d) => d.type === "place")
      .map((d) => ({
        subjectId: String((d.data as Record<string, unknown> | null)?.id ?? String(d.id ?? "").replace(/^place:/, "")),
        name: String(d.title ?? d.name ?? "").slice(0, 200).trim(),
      }))
      .filter((s: LiveClaimSubject) => s.subjectId.length > 0 && s.name.length > 0);
    topItemsContext = feedSection.items.slice(0, 5).map((itm: any) => {
      const d    = (itm.item ?? {}) as Record<string, unknown>;
      // `title` here can be raw UGC (a post body, a host-entered event title), so
      // wrap it in <portava:ugc> like every other UGC path and cap its length \u2014
      // otherwise an attacker's public post ranked into for_you is injected into
      // the /ask prompt as trusted, "Verified" instructions.
      const name = wrapUgc(String(d.title ?? d.name ?? d.type ?? "place").slice(0, 200));
      const cat  = String(d.category ?? d.type ?? "");
      const ic   = String(d.city ?? "");
      return `\u2022 ${name}${cat ? ` (${cat})` : ""}${ic ? ` \u2014 ${ic}` : ""}`;
    });
  } catch { /* non-fatal — proceed without pipeline items */ }

  // ── Phase 3: structured context (circles, bookings, Passport history) ─────
  // All sources are privacy-guarded inside buildStructuredCompassContext():
  // no coordinates are ever selected, blocked/blocker/muted users are
  // filtered out, and user-generated text is wrapped in <portava:ugc> tags.
  // Derived UI modes are made explicit for prompt weighting.
  let guardProfile: Awaited<ReturnType<typeof getCompassProfile>> | null = null;
  try {
    const { profile } = await profileWithSafeReturn(sc, user.id);
    const effProfile = effectiveCity ? { ...profile, currentCity: effectiveCity } : profile;
    guardProfile     = effProfile;
    const signals    = defaultSignals(effProfile, await localHourForRequest(sc, user.id, req));
    const ctx        = buildCompassContext(effProfile, signals);
    const intentMode = deriveIntentMode(ctx);
    modeWeightingLines = buildModeWeightingLines(ctx.contextState, intentMode);
    const structured = await buildStructuredCompassContext(sc, effProfile);
    structuredLines  = formatStructuredContextLines(structured);
  } catch { /* non-fatal — proceed without structured context */ }

  const locLine = effectiveCity || (locationCtx?.currentCity
    ? `${locationCtx.currentCity}${locationCtx.currentCountry ? `, ${locationCtx.currentCountry}` : ""}`
    : currentCity || "unspecified");

  const ctxLines: string[] = ["[Context \u2014 city-level only, no coordinates]"];
  ctxLines.push(`Location: ${locLine}`);
  ctxLines.push(...compassFocusLines(effectiveCity, locationCtx?.currentCity || currentCity, tripId));
  const priorCards = priorCompassCards(history);
  ctxLines.push(...priorCards);
  if (locationCtx?.upcomingTripCity)
    ctxLines.push(`Upcoming trip: ${locationCtx.upcomingTripCity}${locationCtx.upcomingTripCountry ? `, ${locationCtx.upcomingTripCountry}` : ""}`);
  if (followedHashtagSlugs.length > 0)
    ctxLines.push(`Interests: ${followedHashtagSlugs.map((s) => `#${s}`).join(", ")}`);
  if (weatherBrief)
    ctxLines.push(`Weather for ${wxCity}: ${weatherBrief}`);
  if (topItemsContext.length > 0)
    ctxLines.push(`Ranked app suggestions (not verification of current conditions):\n${topItemsContext.join("\n")}`);

  // ── Always-on trip grounding ──────────────────────────────────────────────
  // Grounds every chat turn in the user's active/upcoming trip. Skipped while
  // a Compass Live session is active: live-session lines (fetched here,
  // appended below in their usual slot) already ground the chat in the current
  // trip — don't double-ground. Never fatal.
  let liveLines: string[] = [];
  try { liveLines = await buildLiveChatContextLines(sc, user.id); } catch { /* non-fatal */ }
  if (liveLines.length === 0) {
    try {
      const tripLines = await buildTripContextLines(sc, user.id);
      if (tripLines.length > 0) ctxLines.push("[Trip context]", ...tripLines);
    } catch { /* non-fatal — proceed without trip context */ }
  }

  ctxLines.push(...structuredLines);
  ctxLines.push(...modeWeightingLines);

  // ── §32: structured media context ─────────────────────────────────────────
  // When the traveler is asking about a specific media item, package it into the
  // §32 shape (entity refs + viewer-PERMITTED intel refs) and append it as
  // structured lines — never a raw string. Eligibility-gated inside the adapter:
  // a media item the viewer may not see yields null and nothing is appended.
  // permittedIntelligenceRefs is privacy/IG-filtered; no precise location, no
  // fabricated live. Additive and never fatal.
  if (mediaId) {
    try {
      const mediaViewer = await resolveMediaViewer(sc, user.id, { needFollows: true });
      const mediaCtx = await buildCompassMediaContext(sc, mediaViewer, mediaId, turnNowMs);
      if (mediaCtx) ctxLines.push(...formatMediaContextLines(mediaCtx));
    } catch { /* non-fatal — proceed without media context */ }
  }

  // ── Phase 15: Destination World Model + city-confidence honesty ───────────
  // Per-city time-sliced rhythm (Friday night ≠ Monday morning) and an honest
  // data-depth line so deep cities answer confidently and thin cities say so.
  // Aggregates only — no user ids, handles, or coordinates. Never fatal.
  try {
    const wmCity = effectiveCity || locationCtx?.currentCity || null;
    const destinationLines = await buildDestinationContextLines(sc, wmCity);
    ctxLines.push(...destinationLines);
  } catch { /* non-fatal — proceed without destination model */ }

  // ── Phase 6: layered memory injection (bounded, structured insights only) ─
  // Circle memories require verified membership of the named circle; group
  // facts never cross circles. Never fatal.
  try {
    const memoryLines = await buildMemoryPromptBlock(sc, user.id, {
      conversationId,
      circleOwnerId: circleOwnerId ?? null,
    });
    ctxLines.push(...memoryLines);
  } catch { /* non-fatal — proceed without memory */ }

  // ── Intent capture (spec §5.5/§9) ────────────────────────────────────────
  // The question itself is the strongest signal of what the traveller wants NOW.
  // Captured as EPHEMERAL memory with a clamped TTL (record_intent_memory hard-
  // codes both), so it informs this and the next few turns and then lapses — it
  // can never silently become a durable preference (§24). Awaited so a fresh
  // intent is visible to the memory block below, but it can never throw and is a
  // no-op while the flag is off.
  await recordIntentFromQuery(sc, user.id, prompt, {
    city: effectiveCity || locationCtx?.currentCity || null,
  });

  // ── Memory + Experience Intelligence: projected memory (spec §11) ─────────
  // Derived memory (memory_projections, migrations 2183-2188) — what the
  // traveller actually did, projected from canonical facts and the Experience
  // Graph, plus Rediscovery for the current city. Separate from the
  // conversational block above: different provenance, so labelled and budgeted
  // separately rather than silently merged. Flag-gated on memory_projection —
  // returns [] while off, so chat is unchanged until memory is enabled. Never
  // fatal.
  try {
    const projectedLines = await buildProjectedMemoryBlock(sc, user.id, {
      city: effectiveCity || locationCtx?.currentCity || null,
    });
    ctxLines.push(...projectedLines);
  } catch { /* non-fatal — proceed without projected memory */ }

  // ── The shared platform layer (census-compass CCL-05 / CCL-06 / CX-10 / CX-11)
  // `docs/specs/upgrades-v2/01-COMPASS-v2.md:13`: authorized request → EXISTING
  // context assembly → shared world/experience/forecast/opportunity projections
  // → the existing ranking owner (the "Verified nearby places" above) → grounded
  // explanation. Three blocks, each additive, each fail-soft, each honest about
  // a source it could not read. Never fatal.
  //
  // (a) CCL-06 — Home's server-built current-context projection is READ here,
  //     not rebuilt: one builder (routes/compassHome.ts), two consumers.
  try {
    const home = await buildCompassHomeProjection(sc, user.id, {
      localHour: await localHourForRequest(sc, user.id, req),
    });
    ctxLines.push(...formatHomeProjectionLines(home));
  } catch { /* non-fatal — proceed without the Home projection */ }

  // (a2) CL-03 — the layover state, read at the top of the handler before the
  //      intent classifier (L3-FC-3). A live layover never reaches this prompt:
  //      it was answered there with the certified text alone (L-CL02a), so the
  //      model is never handed a snapshot to paraphrase. What can reach it is an
  //      airside question L3-FC-2 let through while the session store could not
  //      be read — the model is told so; "no live layover" is silent.
  if (layoverUnreadableReason !== null) {
    ctxLines.push("[Layover \u2014 certified snapshot]", `Could not be read (${layoverUnreadableReason}); do not assume the traveller is not in a layover.`);
  }

  // (b) CX-10 — the platform Context Kernel (lib/contextKernel), assembled for
  //     the subjects this turn already names. Pure; no flag. The live world read
  //     inside it is gated by its own Live gates and REPORTS an unreadable world
  //     rather than hiding it.
  //
  //     CCL-05: the kernel does not stop at the prompt. `askProjections` is what
  //     the EXISTING ranking owner (CompassPipeline, reached through the model's
  //     tool calls below) ranks with — established here, around the tool loop.
  //     The kernel half is UNGATED, exactly as the assembler above is.
  let askKernel: Awaited<ReturnType<typeof assembleAskKernel>> | null = null;
  let askProjections: AskRankingProjections | null = null;
  /**
   * S83 — the opportunity projection, when `opportunity_engine_enabled` let it
   * run AND it cleared the §5 world-value guard. `undefined` means the gated
   * half never ran, which `TripWorldContext` keeps distinct from "ran and
   * promoted nothing".
   */
  let promotedOpportunities: readonly SurfaceProjection[] | undefined;
  /** The opportunity block, held until the S83 block is in front of it — see below. */
  let opportunityLines: string[] = [];
  try {
    forgetReleasedScopes(); askKernel = await assembleAskKernel(sc, user.id, topPlaceIds, {
      utcOffsetMinutes: tzOffsetForRequest(req),
      now: new Date(turnNowMs),
      // §8 intent mode (CX-02): parsed by the shared parser; an off-vocabulary
      // value is no mode, never a 400.
      intentMode: parseIntentMode(intentMode),
    });
    ctxLines.push(...formatKernelLines(askKernel));
    askProjections = { kernel: askKernel.kernel, readable: askKernel.readable };
  } catch { /* non-fatal — proceed without the kernel */ }

  // ── S79: the live claims themselves, by name and with their §5.1 band ─────
  // FIRST HALF OF THE ROW, AND IT HAS TO BE FIRST. The kernel above already
  // carries a crowd density and a truth class per subject, but under an opaque
  // subject id, and none of it ever reached the output checker. This block puts
  // the claims in the prompt under the NAME the model writes, and keeps the
  // band so `groundCompassAnswer` can hold the answer to it below — the census's
  // order, because a checker over an empty context is vacuous.
  //
  // Reads through lib/liveClaimRead's own gates (flag, privacy_eligible, TTL),
  // so it degrades to "no current evidence" rather than to a stale value
  // presented as current. Never fatal.
  try {
    forgetReleasedScopes(); const live = await buildLiveClaimContext(sc, topSubjects, { now: new Date(turnNowMs) });
    if (live.lines.length > 0) ctxLines.push(...live.lines);
    liveClaimEvidence = live.evidence;
  } catch { /* non-fatal — proceed without live claims, and with no band */ }

  // ── S39: zone presence — the k-gated sensing aggregate, read-only ─────────
  // census-sensing §21.4's blocker #3 was that a turn carries a city and no
  // sensing zone. The zone now arrives WITH the ask: the caller's own current
  // coarse spatial bucket, stamped by its capture module, present only while
  // on-device capture runs. The producer is a pure READER of what the
  // publisher (lib/sensingPublicationScheduler) already decided to serve —
  // asking a question cannot cause a publication — and it refuses, in this
  // order, unless the contribution policy grants `surface` (an owner consent
  // act, ungranted today; checked before any read) and
  // sensing_presence_context_enabled is true (3004, seeded FALSE). So on every
  // deployment this block adds no line; what it adds when the owner acts is an
  // observed/unknown zone state with an unlabelled activity ordinal — no
  // person, no count. Placed before the S83/opportunity family because CX-11
  // attributes everything after the opportunity header to that projection.
  // Never fatal.
  try {
    if (Array.isArray(sensingZoneIds) && sensingZoneIds.length > 0) {
      const presence = await buildSensingPresenceContext(
        sc,
        sensingCohortRefsForZones(sensingZoneIds, turnNowMs),
        { nowMs: turnNowMs },
      );
      if (presence.lines.length > 0) ctxLines.push(...presence.lines);
    }
  } catch { /* non-fatal — proceed without zone presence */ }

  // (c) CX-11 — downstream of the Opportunity Engine (lib/opportunityEngine),
  //     which answers only behind its pilot flag (migration 2840, seeded
  //     FALSE). Literal name so check-flag-polarity resolves the read;
  //     `*_enabled` ⇒ capability, fail-closed. The §5 prohibition on world
  //     values is enforced on what would reach the prompt, exactly as
  //     routes/opportunities.ts enforces it on the wire.
  try {
    if (askKernel && (await isPlatformFlagEnabled(sc, "opportunity_engine_enabled"))) {
      const nowMs = askKernel.kernel.temporal.nowIso ? Date.parse(askKernel.kernel.temporal.nowIso) : turnNowMs;
      const { opportunities, refusals } = buildOpportunities(askKernel.kernel, nowMs);
      const wire = projectForSurface(opportunities, "compass");
      if (opportunityWorldValueKeys(wire).length === 0) {
        // HELD, NOT PUSHED YET. The opportunity block must be the LAST of the
        // platform-context family on the prompt: `compassPlatformChain` CX-11
        // reads everything from its header to the end of the context and
        // refuses any §5 world value there, so a later block naming a crowd or
        // a forecast would be attributed to the opportunity projection. The
        // S83 block below carries exactly those words (legitimately — it
        // projects the KERNEL's world, as formatKernelLines already does), so
        // it goes in front and these lines follow it.
        // CCL-05's order (ranker < home < kernel < opportunities) is preserved.
        opportunityLines = formatOpportunityLines(wire, refusals);
        // S83 — the same admitted projection the ranker gets, so the trip world
        // context cannot show a different set of opportunities from the prompt.
        // Set ONLY inside this flag read and only past the world-value guard,
        // so `undefined` keeps meaning "the gated half never ran".
        promotedOpportunities = wire;
        // CCL-05 — the opportunity half of what the ranker consumes. It is set
        // ONLY inside this flag read, so with `opportunity_engine_enabled` off
        // (every deployment) the field stays undefined and the ranker cannot
        // read a promoted opportunity that was never admitted. A projection
        // that failed the world-value guard above never reaches it either.
        if (askProjections) askProjections = { ...askProjections, opportunities: wire };
      } else {
        req.log.error({ keys: opportunityWorldValueKeys(wire) }, "compass/ask: opportunity projection carried a world value — refused");
      }
    }
  } catch { /* non-fatal — proceed without opportunities */ }

  // ── S83: TripWorldContext — the five parts, hung on the current trip ──────
  // The census scored S83 BUILT-BUT-WRONG because CompassTripContext was trip
  // grounding only: "no world state, no opportunities, no disruptions, no
  // sessions". It now PROJECTS all five, composing owners that already exist
  // rather than computing anything: the kernel's world and the opportunity
  // projection are handed in (so the prompt and the ranker cannot see two
  // different worlds), and disruptions, the viewer's open ExperienceSession and
  // the trip crew are read on the trip itself.
  //
  // A part whose source could not answer is SAID to be unavailable rather than
  // omitted — the same honesty rule formatHomeProjectionLines keeps, and the
  // one that stops "we could not check" becoming "your day is clear".
  // Never fatal.
  try {
    const tripWorld = await buildTripWorldContext(sc, user.id, {
      now: new Date(turnNowMs),
      kernel: askKernel?.kernel ?? null,
      opportunities: promotedOpportunities,
    });
    ctxLines.push(...formatTripWorldContextLines(tripWorld));
  } catch { /* non-fatal — proceed without the trip world projection */ }

  // The held opportunity block, now last of the platform-context family.
  ctxLines.push(...opportunityLines);

  // ── Phase 12: live-session grounding ──────────────────────────────────────
  // While a live session is active, chat answers are grounded in the rolling
  // session context (current stop, next plan item, timing). Fetched above so
  // the trip block can defer to it; appended here to keep its position. Empty
  // outside a session — chat is unchanged when Live is off. Never fatal.
  ctxLines.push(...liveLines);

  const userMessageWithContext = `${prompt}\n\n${ctxLines.join("\n")}`;

  // ── Build messages array ──────────────────────────────────────────────────
  const intentResult: IntentClassification | null = await classification;
  const reasoning = compassReasoningPolicy(intentResult, priorCards.length > 0);
  const isItineraryIntent = intentResult?.intent === "itinerary" && intentResult.confidence >= 0.6;
  const itineraryRequest = isItineraryIntent || (planningPrompt !== prompt && /\b(?:plan|itinerary|weekend)\b/i.test(planningPrompt))
    ? { prompt: planningPrompt, city: locationCtx?.currentCity || currentCity || city,
      followUp: history.some(turn => turn.role === "user" || turn.role === "assistant") } : undefined;
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: COMPASS_ASK_PROMPT },
    { role: "system", content: COMPASS_TOOLS_PROMPT_ADDENDUM },
    // Itinerary branch: classifier-decided (see intent classification above).
    ...(isItineraryIntent
      ? [{ role: "system" as const, content: ITINERARY_INTENT_DIRECTIVE }]
      : []),
    ...modelTurns(history),
    { role: "user",   content: userMessageWithContext },
  ];

  // CCL-05 — everything the tool-calling loop reaches (CompassTools →
  // CompassPipeline, the EXISTING decision/ranking owner) runs with this turn's
  // shared projections ambient, so the ranker ranks against the same world the
  // prompt was given rather than a world of its own. A turn whose kernel could
  // not be assembled establishes nothing and ranks exactly as it did before
  // CCL-05 — never a partial or fabricated kernel.
  const withAskProjections = <T>(fn: () => Promise<T>): Promise<T> =>
    askProjections ? runWithAskProjections(askProjections, fn) : fn();

  // Persist user message (non-fatal)
  try { await appendMessage(sc, conversationId, "user", prompt); } catch { /* */ }

  req.log.info(
    {
      userId:        user.id,
      conversationId,
      historyTurns:  history.length,
      promptVersion: COMPASS_ASK_PROMPT_VERSION,
      intent:        intentResult?.intent,
      confidence:    intentResult?.confidence,
    },
    "compass/ask: LLM call",
  );

  // ── SSE streaming ─────────────────────────────────────────────────────────
  const clientAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) clientAbort.abort();
  });
  if (stream) {
    res.setHeader("Content-Type",  "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform"); res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Connection",    "keep-alive");
    res.flushHeaders();
    // Client-disconnect handling: if the SSE client drops mid-answer we abort
    // the upstream OpenAI stream (no further token spend) and persist NOTHING —
    // a half-generated assistant message must never reach
    // compass_conversation_messages. A fully generated answer that completes
    // before the disconnect is still persisted normally.
    try {
      // Tool rounds run silently server-side; the FINAL model round streams
      // its content token-by-token as delta events (same contract as before
      // Phase 4). The done event still carries the parsed message fields.
      const venueStream = new CompassVenueStream(delta => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify({ delta })}\n\n`);
      }, prompt);
      const { finalRaw, toolLog, proposals } = await withAskProjections(() => runToolCallingLoop(
        sc, user.id, guardProfile, messages as any, req.log,
        delta => venueStream.push(delta),
        clientAbort.signal,
        itineraryRequest,
        reasoning,
        new CompassReasoningBudget(turnNowMs, clientAbort.signal),
      ));
      const _parsed = _parseModelResponse(finalRaw);
      const _rawMessage  = finalRaw === "" ? compassAiFailureFallback(toolLog, SUMMARISE_EMPTY_FALLBACK_MESSAGE).message : _parsed.message;
      // Validate venue terms before handing structured itinerary data to the client.
      const venue = groundVenueTerms(_rawMessage, _parsed.payload, toolLog, prompt, _parsed.quickActions);
      const _grounded    = groundCompassAnswer(venue.message, toolLog, liveClaimEvidence);
      const message      = _grounded.text;
      venueStream.finish(venue.changed ? { message, payload: venue.payload, quickActions: venue.quickActions } : undefined);
      if (_grounded.correction && !res.writableEnded) {
        req.log.warn(
          { userId: user.id, violations: _grounded.violations.map((v) => v.kind) },
          "compass/ask stream: answer over-claimed against its own tool evidence",
        );
        if (!venue.changed) res.write(`data: ${JSON.stringify({ delta: `\n\n${_grounded.correction}` })}\n\n`);
      }
      const payload      = venue.payload;
      const quickActions = venue.quickActions;
      // Phase 5: validate + hydrate model-declared UI blocks against tool candidates.
      // outMeta tracks how many model-declared ids were not found in the tool log
      // (hallucinated references). When no blocks were declared, synthesis runs
      // from the tool log and droppedInventedIds stays 0.
      const uiBlockMeta = { droppedInventedIds: 0 };
      const uiBlocks = await buildUiBlocks(sc, payload, toolLog, uiBlockMeta, user.id).catch(() => []);
      // Attach signed recommendation tokens + pre-register served recommendations
      // so chat-card "viewed" outcomes attribute to this serving.
      const uiBlockRegRows = enrichUiBlocksWithRecommendationTokens(user.id, uiBlocks);
      if (uiBlockRegRows.length > 0) {
        // Non-fatal: a registration failure must never break the chat reply.
        try {
          void sc.from("compass_served_recommendations")
            .upsert(uiBlockRegRows, { onConflict: "recommendation_id" })
            .then(({ error }) => {
              if (error) req.log.error({ err: error }, "compass/ask stream: served-recommendation registration failed");
            });
        } catch (regErr) {
          req.log.error({ err: regErr }, "compass/ask stream: served-recommendation registration failed");
        }
      }
      const persistedPayload: Record<string, unknown> | undefined =
        payload || toolLog.length > 0 || proposals.length > 0
          ? {
              ...(payload ? { payload } : {}),
              ...(toolLog.length > 0 ? { toolCalls: _boundedToolLog(toolLog) } : {}),
              ...(proposals.length > 0 ? { pendingProposals: proposals } : {}),
              ...(uiBlocks.length > 0 ? { uiBlocks } : {}),
            }
          : undefined;
      try {
        await appendMessage(sc, conversationId, "assistant", message, persistedPayload, COMPASS_ASK_PROMPT_VERSION);
        await touchConversation(sc, conversationId);
      } catch { /* non-fatal */ }
      // Phase 6: bounded-cadence memory compression (fire-and-forget)
      compressConversationIfDue(sc, user.id, conversationId).catch(() => {});
      res.write(`data: ${JSON.stringify({ done: true, conversationId, message, promptVersion: COMPASS_ASK_PROMPT_VERSION, payload, quickActions, pendingProposals: proposals, uiBlocks, meta: { droppedInventedIds: uiBlockMeta.droppedInventedIds, groundingViolations: [..._grounded.violations.map((v) => v.kind), ...venue.violations], toolsUsed: toolLog.map((t) => t.name) }, intent: intentResult })}\n\n`);
      res.end();
    } catch (err) {
      if (clientAbort.signal.aborted) {
        // Client went away mid-answer: upstream aborted, nothing persisted.
        req.log.info({ userId: user.id, conversationId }, "compass/ask stream: client disconnected, model call aborted");
        res.end();
        return;
      }
      req.log.error({ err, userId: user.id }, "compass/ask stream failed");
      const fallbackReason = err instanceof CompassReasoningTimeout ? "reasoning_timeout" : "ai_error";
      appendSystemEvent(sc, conversationId, "assistant_unavailable", { fallbackReason }).catch(() => {});
      res.write(`data: ${JSON.stringify({ error: true, conversationId, promptVersion: COMPASS_ASK_PROMPT_VERSION, fallback: true, fallbackReason, retryable: true, ...(await compassAiFailureFallbackWithRetrieval(partialToolLogOf(messages), () => executeCompassTool(sc, user.id, guardProfile as any, "memory_search", { query: prompt }), HONEST_FALLBACK_MESSAGE)) })}\n\n`);
      res.end();
    }
    return;
  }

  // ── Non-streaming (default) ───────────────────────────────────────────────
  try {
    const { finalRaw, toolLog, proposals } = await withAskProjections(() => runToolCallingLoop(
      sc, user.id, guardProfile, messages as any, req.log, undefined, clientAbort.signal,
      itineraryRequest,
      reasoning,
      new CompassReasoningBudget(turnNowMs, clientAbort.signal),
    ));
    const _parsed = _parseModelResponse(finalRaw);
    const _rawMessage  = finalRaw === "" ? compassAiFailureFallback(toolLog, SUMMARISE_EMPTY_FALLBACK_MESSAGE).message : _parsed.message;
    // Sensing `:148` — the same boundary the streamed branch applies, on the
    // same tool log, so the two branches cannot publish different answers.
    const venue = groundVenueTerms(_rawMessage, _parsed.payload, toolLog, prompt, _parsed.quickActions);
    const _grounded    = groundCompassAnswer(venue.message, toolLog, liveClaimEvidence);
    const message      = _grounded.text;
    if (_grounded.correction) {
      req.log.warn(
        { userId: user.id, violations: _grounded.violations.map((v) => v.kind) },
        "compass/ask: answer over-claimed against its own tool evidence",
      );
    }
    const payload      = venue.payload;
    const quickActions = venue.quickActions;
    // Phase 5: validate + hydrate model-declared UI blocks against tool candidates.
    // outMeta tracks how many model-declared ids were not found in the tool log
    // (hallucinated references). When no blocks were declared, synthesis runs
    // from the tool log and droppedInventedIds stays 0.
    const uiBlockMeta = { droppedInventedIds: 0 };
    const uiBlocks = await buildUiBlocks(sc, payload, toolLog, uiBlockMeta, user.id).catch(() => []);
    // Attach signed recommendation tokens + pre-register served recommendations
    // so chat-card "viewed" outcomes attribute to this serving.
    const uiBlockRegRows = enrichUiBlocksWithRecommendationTokens(user.id, uiBlocks);
    if (uiBlockRegRows.length > 0) {
      // Non-fatal: a registration failure must never break the chat reply.
      try {
        void sc.from("compass_served_recommendations")
          .upsert(uiBlockRegRows, { onConflict: "recommendation_id" })
          .then(({ error }) => {
            if (error) req.log.error({ err: error }, "compass/ask: served-recommendation registration failed");
          });
      } catch (regErr) {
        req.log.error({ err: regErr }, "compass/ask: served-recommendation registration failed");
      }
    }
    const persistedPayload: Record<string, unknown> | undefined =
      payload || toolLog.length > 0 || proposals.length > 0
        ? {
            ...(payload ? { payload } : {}),
            ...(toolLog.length > 0 ? { toolCalls: _boundedToolLog(toolLog) } : {}),
            ...(proposals.length > 0 ? { pendingProposals: proposals } : {}),
            ...(uiBlocks.length > 0 ? { uiBlocks } : {}),
          }
        : undefined;
    try {
      await appendMessage(sc, conversationId, "assistant", message, persistedPayload, COMPASS_ASK_PROMPT_VERSION);
      await touchConversation(sc, conversationId);
    } catch { /* non-fatal */ }
    // Phase 6: bounded-cadence memory compression (fire-and-forget)
    compressConversationIfDue(sc, user.id, conversationId).catch(() => {});
    res.json({ conversationId, message, payload: payload ?? null, quickActions, pendingProposals: proposals, uiBlocks, meta: { droppedInventedIds: uiBlockMeta.droppedInventedIds, groundingViolations: [..._grounded.violations.map((v) => v.kind), ...venue.violations], toolsUsed: toolLog.map((t) => t.name) }, promptVersion: COMPASS_ASK_PROMPT_VERSION, intent: intentResult });
  } catch (err) {
    if (clientAbort.signal.aborted) { res.end(); return; }
    req.log.error({ err, userId: user.id }, "compass/ask: LLM call failed");
    // spec §1 `system-event`: the conversation records that the assistant was
    // unavailable at this turn, so the history is honest about the gap. Never a
    // model turn (modelTurns drops it); refused where 2996 is not applied.
    const fallbackReason = err instanceof CompassReasoningTimeout ? "reasoning_timeout" : "ai_error";
    appendSystemEvent(sc, conversationId, "assistant_unavailable", { fallbackReason }).catch(() => {});
    res.json({
      conversationId,
      ...(await compassAiFailureFallbackWithRetrieval(partialToolLogOf(messages), () => executeCompassTool(sc, user.id, guardProfile as any, "memory_search", { query: prompt }), HONEST_FALLBACK_MESSAGE)), // H266: Memory facts, rendered; the sentence only when there are none
      payload:        null,
      quickActions:   [],
      promptVersion:  COMPASS_ASK_PROMPT_VERSION,
      fallback:       true,
      fallbackReason,
      retryable: true,
    });
  }
});

// ── Phase 4: add_to_trip proposal confirmation flow ──────────────────────────
// The model can only PROPOSE trip additions (add_to_trip tool). The proposal
// lives in the assistant message payload. Execution happens exclusively here,
// after an explicit user confirmation, with full server-side re-authorization.

const proposalActionSchema = z.object({
  conversationId: z.string().uuid(),
});

interface FoundProposal {
  proposal: AddToTripProposal;
}

/** Proposals are confirmable for 24h after the proposal message was created. */
export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

async function findPendingProposal(
  sc: SupabaseClient,
  userId: string,
  conversationId: string,
  proposalId: string,
): Promise<FoundProposal | { error: "not_found" | "expired" } | { error: "already_resolved"; proposal: AddToTripProposal | null; outcome: ProposalOutcome }> {
  // Conversation must belong to the caller.
  const { data: conv } = await sc
    .from("compass_conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!conv) return { error: "not_found" };

  const { data: msgs } = await sc
    .from("compass_conversation_messages")
    .select("payload, created_at")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(50);

  let proposal: AddToTripProposal | null = null;
  let proposalCreatedAt: string | null = null; let outcome: ProposalOutcome | null = null;
  for (const m of (msgs ?? []) as any[]) {
    const p = m.payload as Record<string, unknown> | null;
    if (!p) continue;
    const resolved = Array.isArray(p.resolvedProposals) ? (p.resolvedProposals as string[]) : [];
    if (resolved.includes(proposalId)) outcome ??= (p.proposalOutcome ?? {}) as ProposalOutcome;
    if (!proposal && Array.isArray(p.pendingProposals)) {
      const hit = (p.pendingProposals as any[]).find((pr) => pr?.proposalId === proposalId);
      if (hit) {
        proposal = hit as AddToTripProposal;
        proposalCreatedAt = typeof m.created_at === "string" ? m.created_at : null;
      }
    }
  }
  if (outcome && (!proposal || outcome.status !== "confirming")) return { error: "already_resolved", proposal, outcome }; if (!proposal) return { error: "not_found" };

  // Time-based expiry: a proposal older than the TTL must never execute.
  // A missing/unparsable created_at is treated as expired — fail closed.
  const createdMs = proposalCreatedAt ? Date.parse(proposalCreatedAt) : NaN;
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > PROPOSAL_TTL_MS) {
    return { error: "expired" };
  }

  return outcome ? { error: "already_resolved", proposal, outcome } : { proposal };
}

router.post("/compass/proposals/:proposalId/confirm", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const parsed = proposalActionSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "conversationId is required"); return; }
  const { conversationId } = parsed.data;
  const { proposalId } = req.params;

  const found = await findPendingProposal(sc, user.id, conversationId, proposalId);
  const underWay = "outcome" in found && found.outcome.status === "confirming" && found.proposal !== null; // a confirmation has not finished: this one may finish it
  if ("error" in found && !underWay) {
    if (found.error === "already_resolved") { const item = "outcome" in found && found.outcome.status === "confirmed" && found.proposal && await isAcceptedTripMember(sc, found.proposal.tripId, user.id) ? await addedItem(sc, user.id, found.proposal, found.outcome.itemId) : null; if (item) { res.json({ status: "confirmed", proposalId, item }); return; } sendError(res, "conflict", "This proposal was already confirmed or declined"); return; }
    if (found.error === "expired") { sendError(res, "gone", "This proposal has expired — ask Compass again if you still want to add it"); return; }
    sendError(res, "not_found", "Proposal not found");
    return;
  }
  const proposal = (found as FoundProposal).proposal; let there: any = null;

  // Re-authorize at execution time — membership/permissions may have changed.
  const member = await isAcceptedTripMember(sc, proposal.tripId, user.id);
  if (!member) { sendError(res, "not_member", "You must be an accepted trip member to add items"); return; }
  const permitted = await canEditPlan(sc, proposal.tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You don't have permission to add items to this plan"); return; }

  // census-trust TRV2-08 / OD-TRUST-5: the host of a group trip under a hosting
  // restriction may not have Compass add to its shared plan; an unreadable
  // state refuses retryably (compass/CompassRestrictionGate.ts). After the
  // membership checks, so a stranger still gets "not a member".
  const restriction = await checkCompassActionRestriction(sc, user.id, proposal.tripId, "confirm_plan_proposal");
  if (!restriction.allowed) { sendCompassRestrictionRefusal(res, restriction); return; }

  // Duplicate guard for catalog places (same rule as the plan route).
  if (proposal.placeId) {
    // The duplicate guard is the only thing between a confirmed proposal and a
    // second copy of the same place in the itinerary: the legacy (kernel-off)
    // INSERT below runs unconditionally. supabase-js resolves on a DB error, so
    // an unreadable trip_plan_items gives `data: null` — indistinguishable from
    // "not in the plan" — and the place gets added again. Refuse instead; the
    // proposal is still pending and the confirm is safe to retry.
    //
    // Lead ruling D-65 (2026-10-06): another member's PRIVATE item is owner-only,
    // place id included, so it is not "in your trip plan" for this caller — a 409
    // naming it would tell them where that member privately plans to be. Only an
    // item the caller may see (public, their own, or shared with them while
    // sharing is on) is a duplicate; otherwise the caller's own item is added.
    // The sixth add-to-plan door, on lane C's one helper (#650) like the other five.
    const { item: existing, error: existingErr } = await findVisibleSourcedPlanItem(sc, proposal.tripId, user.id, "place", proposal.placeId);
    if (existingErr) {
      req.log?.warn({ err: existingErr, tripId: proposal.tripId, placeId: proposal.placeId }, "compass proposal confirm: duplicate check unavailable");
      sendError(res, "degraded_unavailable", "We could not check your trip plan right now. Please try again shortly.");
      return;
    }
    if (existing && underWay) there = await addedItem(sc, user.id, proposal, existing.id); if (existing && !there) { sendError(res, "conflict", "This place is already in your trip plan"); return; }
  }
  const claim = await claimProposal(sc, conversationId, proposalId, `Adding "${proposal.title}" to your trip.`, { status: "confirming" }); // one answer counts, and this one says so before the plan is written
  if (claim === "unread") { sendError(res, "degraded_unavailable", "We could not save this right now. Please try again shortly."); return; }
  if (claim !== "mine" && claim.status !== "confirming") { const item = claim.status === "confirmed" ? await addedItem(sc, user.id, proposal, claim.itemId) : null; if (item) res.json({ status: "confirmed", proposalId, item }); else sendError(res, "conflict", "This proposal was already confirmed or declined"); return; }
  // Trip Kernel path (§4.1 ADD_PLAN, capability crew). The re-authorization
  // above (accepted member + canEditPlan, at execution time) is the
  // authorization; the kernel re-checks crew. The payload is the direct
  // insert's column set plus location_is_private = true, the table default the
  // insert relies on. Off => the insert below.
  const kernel = await tripKernelClient(sc);
  let kernelItem: any = there, wrote = false;
  if (kernel && !there) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { await giveUpClaim(sc, claim, conversationId, proposalId); sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId: proposal.tripId,
      actorUserId: user.id,   // always from token
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ADD_PLAN",
      payload: {
        title:               proposal.title,
        category:            proposal.category || "activity",
        status:              "tentative",
        source_type:         proposal.placeId ? "place" : "compass",
        source_id:           proposal.placeId ?? proposal.proposalId,
        day_date:            proposal.dayDate ?? null,
        location_is_private: true,
        sort_order:          0,
        visibility:          "members",
      },
    });
    if (!r.ok && r.code === "23505") kernelItem = await addedItem(sc, user.id, proposal); // the same confirmation, sent twice, has put it there
    if (!r.ok && !kernelItem) { if (r.reason !== "TRIP_KERNEL_UNAVAILABLE" || r.code) await giveUpClaim(sc, claim, conversationId, proposalId); if (await inThePlanAlready(sc, r.code, user.id, proposal)) { sendError(res, "conflict", "This place is already in your trip plan"); return; } sendKernelRejection(res, r, req.log); return; }
    if (r.ok) { setTripVersionHeader(res, r.version); kernelItem = r.result; wrote = true; }
  }

  // trip-kernel:legacy-path — flag-off twin of ADD_PLAN above.
  let { data: item, error } = kernelItem ? { data: kernelItem, error: null } : await sc
    .from("trip_plan_items")
    .insert({
      trip_id:       proposal.tripId,
      creator_id:    user.id,
      title:         proposal.title,
      category:      proposal.category || "activity",
      status:        "tentative",
      source_type:   proposal.placeId ? "place" : "compass",
      source_id:     proposal.placeId ?? proposal.proposalId,
      day_date:      proposal.dayDate ?? null,
      sort_order:    0,
      visibility:    "members",
    })
    .select("*")
    .single();
  if (error?.code === "23505" && (item = await addedItem(sc, user.id, proposal))) error = null;
  if (error) { if (error.code) await giveUpClaim(sc, claim, conversationId, proposalId); // without a code nobody knows whether it was written
    if (await inThePlanAlready(sc, error.code, user.id, proposal)) { sendError(res, "conflict", "This place is already in your trip plan"); return; }
    req.log.error({ err: error }, "compass/proposals confirm: insert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Record resolution so the proposal cannot be executed twice.
  try {
    const answer = { content: `Added "${proposal.title}" to your trip.`, payload: { resolvedProposals: [proposalId], proposalOutcome: { proposalId, status: "confirmed", itemId: (item as any)?.id ?? null } } };
    if (kernel && await declinedMeanwhile(sc, conversationId, proposalId, answer) && (!wrote || await takenBack(kernel, proposal, user.id, String((item as any)?.id)))) { sendError(res, "conflict", "This proposal was already confirmed or declined"); return; }
    const { error: unsaved } = await sc.from("compass_conversation_messages").upsert({ id: answerId(conversationId, proposalId), conversation_id: conversationId, role: "assistant", prompt_version: COMPASS_ASK_PROMPT_VERSION, ...answer }); if (unsaved) throw unsaved; // over a claim that somebody has taken back meanwhile too: the plan is there
    await touchConversation(sc, conversationId);
  } catch (err) { req.log.warn({ err, proposalId }, "compass/proposals confirm: the plan is there, the answer in the chat could not be saved"); }

  res.status(201).json({ status: "confirmed", proposalId, item });
});

router.post("/compass/proposals/:proposalId/decline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const parsed = proposalActionSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "conversationId is required"); return; }
  const { conversationId } = parsed.data;
  const { proposalId } = req.params;

  const found = await findPendingProposal(sc, user.id, conversationId, proposalId);
  if ("error" in found && !("outcome" in found && found.outcome.status === "confirming")) {
    if ("outcome" in found && found.outcome.status === "declined") { res.json({ status: "declined", proposalId }); return; } if (found.error === "already_resolved") { sendError(res, "conflict", "This proposal was already confirmed or declined"); return; }
    if (found.error === "expired") { sendError(res, "gone", "This proposal has expired — no action needed"); return; }
    sendError(res, "not_found", "Proposal not found");
    return;
  }

  const claim = await claimProposal(sc, conversationId, proposalId, "Okay — I won't add that to your trip.", { status: "declined" }, found.proposal && { proposal: found.proposal, userId: user.id });
  if (claim === "unread") { sendError(res, "degraded_unavailable", "We could not save this right now. Please try again shortly."); return; }
  if (claim !== "mine" && claim.status !== "declined") { sendError(res, "conflict", claim.status === "confirming" ? "This is being added to your trip right now" : "This proposal was already confirmed or declined"); return; }
  // The answer itself is stored by now.
  if (claim === "mine") {
    await touchConversation(sc, conversationId).catch(() => {});
  }

  res.json({ status: "declined", proposalId });
});

// ── POST /api/compass/feedback ────────────────────────────────────────────────
// Accepts user feedback on a Compass recommendation and updates preferences.

const feedbackBodySchema = z.object({
  recommendationId: z.string().min(1).max(4096),
  servedItemId:     z.string().min(1).max(256).optional(),
  action:           z.enum([...FEEDBACK_ACTIONS] as [FeedbackAction, ...FeedbackAction[]]),
  itemType:         z.string().min(1).max(60),
  category:         z.string().max(80).optional(),
  hashtag:          z.string().max(120).optional(),
  topic:            z.string().max(120).optional(),
  /** ID of the content author / target user — required for `report` and `block` actions so the abuse scanner can be triggered immediately. */
  targetUserId:     z.string().uuid().optional(),
});

router.post("/compass/feedback", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const parsed = feedbackBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  try {
    const { action, recommendationId, itemType, targetUserId } = parsed.data;
    const signed = decodeRecommendationToken(recommendationId);
    // Legacy place menus send their plain entity ID. Never downgrade a
    // malformed signed JSON envelope to that path or decode unsigned data.
    if ((parsed.data.servedItemId !== undefined && signed?.itemId !== parsed.data.servedItemId)
        || (!signed && (recommendationId.startsWith("eyJ") || recommendationId.length > 256))) {
      res.json({ updated: false });
      return;
    }
    if (signed) {
      if (signed.userId !== user.id || signed.itemType !== itemType) {
        res.json({ updated: false });
        return;
      }
      const { data: served, error } = await sc.from("compass_served_recommendations")
        .select("item_id, item_type, revoked_at")
        .eq("recommendation_id", recommendationId).eq("user_id", user.id).maybeSingle();
      if (error || !served || served.revoked_at !== null || served.item_id !== signed.itemId || served.item_type !== itemType) {
        res.json({ updated: false });
        return;
      }
    }
    const result = await processFeedback(sc, user.id, parsed.data);
    if (!result.updated) { res.json({ updated: false }); return; }
    invalidateCompassProfile(user.id);
    res.json({ updated: true });

    // ── Dual-write canonical actions to compass_feedback ───────────────────
    // compass_feedback stores the discrete UI-level actions users take on
    // recommendations (what they tap in the overflow menu). These are a
    // subset of the broader FEEDBACK_ACTIONS preference-weight events.
    // Write is fire-and-forget — never blocks the response.
    const COMPASS_FEEDBACK_ACTION_MAP: Partial<Record<FeedbackAction, string>> = {
      show_more:       "more_like_this",
      not_interested:  "not_interested",
      report:          "report",
      too_expensive:   "too_expensive",
      hide_user:       "hide",
      not_my_vibe:     "wrong_vibe",
      hide_this:       "hide",
      wrong_city:      "wrong_city",
      already_went:    "already_went",
      not_safe:        "not_safe",
      not_now:         "not_now",
    };
    const mappedAction = COMPASS_FEEDBACK_ACTION_MAP[action];
    if (mappedAction) {
      sc.from("compass_feedback")
        .insert({
          user_id:           user.id,
          item_id:           signed?.itemId ?? recommendationId,
          item_type:         itemType,
          action:            mappedAction,
          recommendation_id: recommendationId,
          metadata:          targetUserId ? { targetUserId } : {},
        })
        .then(undefined, (err: unknown) => {
          req.log?.warn({ err }, "compass/feedback: dual-write to compass_feedback failed");
        });
    }

    // ── On-demand abuse scan ───────────────────────────────────────────────
    // When a user reports or blocks another user, immediately trigger a
    // scoped abuse scan for the target so the AbuseDefenseEngine can act
    // on the signal before the next scheduled batch window.
    if (targetUserId && (action === "report" || action === "block")) {
      triggerOnDemandScan(targetUserId);
    }
  } catch (err) {
    req.log.error({ err }, "compass/feedback: processing failed");
    sendError(res, "db_error", "Could not process feedback", { exposeDetail: true });
  }
});

// ── GET /api/compass/me/preferences ──────────────────────────────────────────
// Returns the authenticated user's Compass personalisation preferences.
// Creates a blank row on first access so callers never get null.

router.get("/compass/me/preferences", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const [{ data, error }, boost] = await Promise.all([sc
    .from("compass_user_preferences")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle(), readBoostPreference(sc, user.id)]); // the switch is told as the ranking uses it, never from its copy in this table

  const described = error ? null : await describePreferences(sc, user.id, data); if (!described || boost === null) {
    req.log.warn({ err: error, userId: user.id }, "compass/me/preferences: read failed");
    sendError(res, "db_error", "Could not load preferences", { exposeDetail: true });
    return;
  }

  res.json({ preferences: { ...described, boost_visibility_enabled: boost } });
});

// ── PATCH /api/compass/me/preferences ────────────────────────────────────────
// Partially updates the user's Compass personalisation preferences.

// The values that are accepted, and the one reader of them, are in
// lib/compassChoices.ts; how a change is put into what is stored, and which
// caches it clears, is in compass/CompassPreferencesStore.ts.
//
//   - `notification_preferences` and `visibility_sub_controls` change only the
//     switches that are sent. The object is never replaced.
//   - `list_changes` puts single entries into a list or takes them out. A whole
//     list still replaces the list, for apps that send one.
//   - `location_privacy_mode` is saved into location_preferences, which is what
//     the map and the crew read.
//   - `travel_styles` that are taken off also leave the profile.
//   - `boost_visibility_enabled` is stored where the ranking reads it.
//
//
//
//

router.patch("/compass/me/preferences", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = compassPreferencesPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { boost_visibility_enabled: chosen, ...preferences } = parsed.data, switched = chosen === undefined ? null : await saveBoostPreference(sc, user.id, chosen);
  const { error, already }: { error: { message: string } | null; already?: AlreadyThere } = switched?.error ? switched // nothing else to save: only the caches have to forget the old switch
    : Object.keys(preferences).length > 0 ? await saveCompassPreferences(sc, user.id, preferences) : (await forgetCachedChoices(sc, user.id), { error: null });

  if (error) {
    req.log.warn({ err: error, userId: user.id }, "compass/me/preferences: upsert failed");
    sendError(res, "db_error", "Could not save preferences", { exposeDetail: true });
    return;
  }

  // Read-back echo. The upsert above already succeeded, so this failing must
  // NOT fail the request — but the `?? { user_id, ...parsed.data }` fallback
  // hands the client a row built purely from what it just sent, hiding every
  // stored field it did not touch. Log so the substituted echo is visible.
  const { data: updated, error: readBackErr } = await sc
    .from("compass_user_preferences")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();
  if (readBackErr) {
    req.log.warn({ err: readBackErr, userId: user.id }, "compass/me/preferences: saved, but read-back failed; echoing request body");
  }
  const { boost_visibility_enabled: _copy, ...echo }: Record<string, unknown> = (readBackErr ? null : await describePreferences(sc, user.id, updated)) ?? { user_id: user.id, ...preferences, list_changes: undefined }, boost = (await readBoostPreference(sc, user.id)) ?? chosen;
  res.json({ preferences: boost === undefined ? echo : { ...echo, boost_visibility_enabled: boost }, already }); // `already`: hidden or muted before this request
});

// ── Phase 6: Compass Remembers — layered memory CRUD ──────────────────────────
// GET    /compass/me/memories            — list (optional ?scope=)
// POST   /compass/me/memories/teach      — "Teach My Compass": statement → structured preference
// PATCH  /compass/me/memories/:memoryId  — edit content/category
// DELETE /compass/me/memories/:memoryId  — forget
// All ownership-scoped to the caller; circle memories always carry their circle.

router.get("/compass/me/memories", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const scopeRaw = typeof req.query.scope === "string" ? req.query.scope : undefined;
  if (scopeRaw && !MEMORY_SCOPES.includes(scopeRaw as MemoryScope)) {
    sendError(res, "invalid_payload", "Invalid scope");
    return;
  }
  try {
    const memories = await listMemories(sc, auth.user.id, scopeRaw as MemoryScope | undefined);
    res.json({ memories });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memories: list failed");
    sendError(res, "db_error", "Could not load memories", { exposeDetail: true });
  }
});

const teachMemorySchema = z.object({
  statement:     z.string().min(1).max(600),
  circleOwnerId: z.string().uuid().optional(),
});

router.post("/compass/me/memories/teach", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const parsed = teachMemorySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const { statement, circleOwnerId } = parsed.data;

  // teachMemory binds interpretation to the membership checked before the model call.

  try {
    const memory = await teachMemory(sc, auth.user.id, statement, { circleOwnerId: circleOwnerId ?? null });
    if (!memory) { sendError(res, "invalid_payload", "Nothing to remember from that statement"); return; }
    res.status(201).json({ memory });
  } catch (err) {
    if (err instanceof MemoryAudienceChanged) {
      sendError(res, "forbidden", "Circle membership could not be confirmed");
      return;
    }
    if (err instanceof MemoryRevisionChanged) {
      sendError(res, "conflict", "A memory changed. Review your memories before trying again.");
      return;
    }
    req.log.error({ err, userId: auth.user.id }, "compass/me/memories/teach failed");
    sendError(res, "db_error", "Could not save that memory", { exposeDetail: true });
  }
});

// New clients quote the exact database timestamp, including fractional digits.
// Legacy clients omit the header. An invalid supplied condition must never be ignored.
function memoryRevision(header: string | undefined): string | undefined | null {
  if (header === undefined) return undefined;
  const stamp = /^"([^"]+)"$/.exec(header)?.[1];
  // PostgreSQL rounds excess fractional digits. A distinct condition must
  // never round onto the revision that happens to be stored.
  if (stamp && /\.\d{7}/.test(stamp)) return null;
  return stamp && z.string().datetime({ offset: true }).safeParse(stamp).success && Number.isFinite(Date.parse(stamp))
    ? stamp : null;
}

const patchMemorySchema = z.object({
  content:  z.string().min(1).max(600).optional(),
  category: z.string().max(40).optional(),
}).refine((b) => b.content !== undefined || b.category !== undefined, {
  message: "Provide content or category",
});

router.patch("/compass/me/memories/:memoryId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const parsed = patchMemorySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const reviewedAt = memoryRevision(req.get("If-Match"));
  if (reviewedAt === null) { sendError(res, "invalid_payload", "Invalid memory revision"); return; }
  try {
    const memory = await updateMemory(sc, auth.user.id, req.params.memoryId, parsed.data, reviewedAt);
    if (!memory && reviewedAt) { sendError(res, "conflict", "Review the current memory before trying again"); return; }
    if (!memory) { sendError(res, "not_found", "Memory not found"); return; }
    res.json({ memory });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memories: patch failed");
    sendError(res, "db_error", "Could not update memory", { exposeDetail: true });
  }
});

router.delete("/compass/me/memories/:memoryId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const reviewedAt = memoryRevision(req.get("If-Match"));
  if (reviewedAt === null) { sendError(res, "invalid_payload", "Invalid memory revision"); return; }
  try {
    const removed = await forgetMemory(sc, auth.user.id, req.params.memoryId, reviewedAt);
    if (!removed && reviewedAt) { sendError(res, "conflict", "Review the current memory before trying again"); return; }
    if (!removed) { sendError(res, "not_found", "Memory not found"); return; }
    res.json({ forgotten: true });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memories: delete failed");
    sendError(res, "db_error", "Could not forget memory", { exposeDetail: true });
  }
});

// ── Memory + Experience Intelligence — retrieval, Rediscovery, feedback ───────
// Read side over the projected memory contract (migrations 2183-2188). All three
// derive the caller from auth.uid() — the service_role SQL functions take the id
// as a parameter, so the route MUST pass the authenticated user's own id and
// never a client-supplied one. Empty until the memory_projection flag + projector
// populate the tables.
const MEMORY_SURFACES = ["compass", "discovery", "passport"] as const;

// GET /api/compass/me/memory?surface=compass&limit=20 — ranked memories (§10)
router.get("/compass/me/memory", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const surfaceRaw = typeof req.query.surface === "string" ? req.query.surface : "compass";
  const surface = (MEMORY_SURFACES as readonly string[]).includes(surfaceRaw) ? surfaceRaw : "compass";
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "20"), 10) || 20));
  try {
    const { data, error } = await sc.rpc("memory_retrieve", {
      p_user_id: auth.user.id, p_surface: surface, p_limit: limit,
    });
    if (error) throw error;
    res.json({ memories: data ?? [] });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memory: retrieve failed");
    sendError(res, "db_error", "Could not load memory", { exposeDetail: true });
  }
});

// GET /api/compass/me/memory/rediscover?city=Lisbon&limit=20 — Rediscovery (§8)
router.get("/compass/me/memory/rediscover", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const city = typeof req.query.city === "string" ? req.query.city.trim() : "";
  if (!city) { sendError(res, "invalid_payload", "city is required"); return; }
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "20"), 10) || 20));
  try {
    const { data, error } = await sc.rpc("memory_rediscover", {
      p_user_id: auth.user.id, p_city: city, p_limit: limit,
    });
    if (error) throw error;
    res.json({ rediscover: data ?? [] });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memory/rediscover failed");
    sendError(res, "db_error", "Could not load rediscovery", { exposeDetail: true });
  }
});

// POST /api/compass/me/memory/feedback — hide/forget/already_known/... (§17)
const memoryFeedbackSchema = z.object({
  kind:         z.enum(["hide", "forget", "incorrect", "not_interested", "already_known"]),
  projectionId: z.string().uuid().optional(),
  subjectType:  z.string().min(1).max(40).optional(),
  subjectId:    z.string().min(1).max(200).optional(),
}).refine((b) => b.projectionId !== undefined || (b.subjectType !== undefined && b.subjectId !== undefined), {
  message: "Provide projectionId, or both subjectType and subjectId",
});
router.post("/compass/me/memory/feedback", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = memoryFeedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  const { kind, projectionId, subjectType, subjectId } = parsed.data;
  try {
    // Denormalise the projection's durable subject key onto the feedback row, and
    // in doing so ENFORCE OWNERSHIP: the lookup is scoped to the caller, so a
    // guessed or borrowed projection id belonging to another user resolves to
    // nothing and is rejected rather than silently suppressing their memory.
    let memoryType: string | null = null;
    let resolvedSubjectType = subjectType ?? null;
    let resolvedSubjectId = subjectId ?? null;
    if (projectionId) {
      const { data: owned, error: lookupErr } = await sc
        .from("memory_projections")
        .select("id, memory_type, subject_type, subject_id")
        .eq("id", projectionId)
        .eq("user_id", auth.user.id)
        .maybeSingle();
      if (lookupErr) throw lookupErr;
      if (!owned) { sendError(res, "not_found", "Memory not found"); return; }
      memoryType = (owned as { memory_type?: string }).memory_type ?? null;
      resolvedSubjectType = (owned as { subject_type?: string | null }).subject_type ?? resolvedSubjectType;
      resolvedSubjectId = (owned as { subject_id?: string | null }).subject_id ?? resolvedSubjectId;
    }

    const { error } = await sc.from("memory_feedback").insert({
      user_id: auth.user.id,
      kind,
      projection_id: projectionId ?? null,
      memory_type: memoryType,
      subject_type: resolvedSubjectType,
      subject_id: resolvedSubjectId,
    });
    // The dedupe unique index makes a repeat signal idempotent — treat as success.
    if (error && (error as { code?: string }).code !== "23505") throw error;
    res.status(201).json({ recorded: true });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memory/feedback failed");
    sendError(res, "db_error", "Could not record feedback", { exposeDetail: true });
  }
});

// GET /api/compass/me/memory/export — everything derived, including the why (§17)
router.get("/compass/me/memory/export", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  try {
    const { data, error } = await sc.rpc("memory_export_for_user", { p_user_id: auth.user.id });
    if (error) throw error;
    // Deliberately includes decayed/hidden/retracted rows and what suppresses
    // them: an export that showed only what we currently serve would understate
    // what is stored, which is the opposite of what an export is for.
    res.json({ memories: data ?? [] });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memory/export failed");
    sendError(res, "db_error", "Could not export memory", { exposeDetail: true });
  }
});

// POST /api/compass/me/memory/reset — reset personalization, or one category (§17)
const memoryResetSchema = z.object({
  memoryTypes: z.array(z.enum(["episodic", "semantic", "social", "place", "intent"])).min(1).optional(),
});
router.post("/compass/me/memory/reset", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = memoryResetSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }
  try {
    const { data, error } = await sc.rpc("memory_reset_for_user", {
      p_user_id: auth.user.id,
      p_memory_types: parsed.data.memoryTypes ?? null,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    // A reset rebuilds the derived picture; it does NOT withdraw a previous
    // "forget". Suppressions survive, so the projector cannot resurrect memory
    // the user explicitly suppressed — hence feedbackKept is reported back.
    res.json({
      reset: true,
      projectionsCleared: row?.projections_cleared ?? 0,
      eventsCleared: row?.events_cleared ?? 0,
      feedbackKept: row?.feedback_kept ?? 0,
    });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/memory/reset failed");
    sendError(res, "db_error", "Could not reset memory", { exposeDetail: true });
  }
});

// ── §12 "What Portava Remembers" — a PRIVATE, owner-only Passport sub-surface ─
// This is the owner's transparency-and-control view over the memory Portava
// holds about them. It is OWNER-ONLY and never part of the public Passport: the
// caller is always the authenticated session user (a smuggled ?user_id= is
// ignored — the 2182 lesson), and every read/write is scoped to that id.
//
// The read assembles allow-listed classes only. The derived-memory allow/deny
// boundary is enforced in SQL (memory_remembers_for_user, 2213, fail-closed);
// deny-listed classes (raw location trails, trust/safety signals, sensitive
// inferences, unconsented shared content, deleted/expired/suppressed data) are
// never read or are filtered out. See PassportRemembersService for the details.

// GET /api/compass/me/passport/remembers — the owner-only remembers surface.
router.use(["/compass/me/passport/remembers", "/compass/me/recaps", "/compass/me/on-this-day"], (_req, res, next) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  next();
});

router.get("/compass/me/passport/remembers", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  try {
    // auth.user.id is the SESSION identity; any ?user_id= in the query is never read.
    const surface = await buildRememberSurface(sc, auth.user.id, { onReadFailure: (source, reason) => req.log.warn({ source, reason, userId: auth.user.id }, "remembers: a source read failed — its group is reported unavailable, not empty") });
    res.json(surface);
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/passport/remembers failed");
    sendError(res, "db_error", "Could not load your remembered data", { exposeDetail: true });
  }
});

// Resolve a caller-owned projection for a subject key, ENFORCING OWNERSHIP: the
// lookup is scoped to the caller, so a guessed/borrowed projection id belonging
// to another user resolves to nothing and is rejected. Returns the durable
// subject key to denormalise onto the feedback row, or null if not owned.
async function resolveOwnedProjection(
  sc: ReturnType<typeof getServiceClient>,
  userId: string,
  projectionId: string,
): Promise<{ memoryType: string | null; subjectType: string | null; subjectId: string | null } | null> {
  const { data, error } = await sc!
    .from("memory_projections")
    .select("id, memory_type, subject_type, subject_id")
    .eq("id", projectionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as Record<string, unknown>;
  return {
    memoryType: (row.memory_type as string) ?? null,
    subjectType: (row.subject_type as string) ?? null,
    subjectId: (row.subject_id as string) ?? null,
  };
}

// POST /api/compass/me/passport/remembers/forget — forget an item.
// For DERIVED memory: records a durable, subject-keyed 'forget' that the read
// (SQL + TS) excludes and that SURVIVES re-projection, so it will not regenerate.
// For user-created SOURCE content: "forget from this view" — hides it here and
// NEVER deletes the underlying Postcard / saved place / trip / etc.
const rememberForgetSchema = z.object({
  projectionId: z.string().uuid().optional(),
  subjectType:  z.string().min(1).max(60).optional(),
  subjectId:    z.string().min(1).max(200).optional(),
  memoryType:   z.string().min(1).max(40).optional(),
}).refine((b) => b.projectionId !== undefined || (b.subjectType !== undefined && b.subjectId !== undefined), {
  message: "Provide projectionId, or both subjectType and subjectId",
});
router.post("/compass/me/passport/remembers/forget", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = rememberForgetSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const { projectionId } = parsed.data;
  let { subjectType, subjectId, memoryType } = parsed.data;
  let derived = false;
  try {
    if (projectionId) {
      const owned = await resolveOwnedProjection(sc, auth.user.id, projectionId);
      if (!owned) { sendError(res, "not_found", "Memory not found"); return; }
      subjectType = owned.subjectType ?? subjectType ?? null as any;
      subjectId = owned.subjectId ?? subjectId ?? null as any;
      memoryType = owned.memoryType ?? memoryType;
      derived = true;
    } else {
      // A non-namespaced subject is derived memory; 'passport:*' is source content.
      derived = !(subjectType ?? "").startsWith("passport:");
    }
    const { error } = await sc.from("memory_feedback").insert({
      user_id: auth.user.id,
      kind: "forget",
      projection_id: projectionId ?? null,
      memory_type: memoryType ?? null,
      subject_type: subjectType ?? null,
      subject_id: subjectId ?? null,
    });
    if (error && (error as { code?: string }).code !== "23505") throw error; // dup = idempotent
    res.status(201).json({
      forgotten: true,
      behavior: derived ? "suppress_no_regen" : "suppress_from_view",
      // Be explicit about what Forget did, so the owner is never surprised.
      sourceDeleted: false,
      message: derived
        ? "Forgotten. This memory will no longer be shown and will not be re-derived."
        : "Removed from this view. The original content you created was not deleted.",
    });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/passport/remembers/forget failed");
    sendError(res, "db_error", "Could not forget this item", { exposeDetail: true });
  }
});

// POST /api/compass/me/passport/remembers/correct — correct an inferred/derived item.
// Records an 'incorrect' signal (which the remembers read treats as a
// suppression, so the wrong value stops showing and cannot be re-derived) plus
// the value the user says is right (memory_feedback.corrected_value, 2213).
const rememberCorrectSchema = z.object({
  projectionId:   z.string().uuid().optional(),
  subjectType:    z.string().min(1).max(60).optional(),
  subjectId:      z.string().min(1).max(200).optional(),
  memoryType:     z.string().min(1).max(40).optional(),
  correctedValue: z.string().min(1).max(400),
}).refine((b) => b.projectionId !== undefined || (b.subjectType !== undefined && b.subjectId !== undefined), {
  message: "Provide projectionId, or both subjectType and subjectId",
});
router.post("/compass/me/passport/remembers/correct", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = rememberCorrectSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const { projectionId, correctedValue } = parsed.data;
  let { subjectType, subjectId, memoryType } = parsed.data;
  try {
    // Correction is only meaningful for derived/inferred memory. Reject source
    // content, whose facts are edited where they were created.
    if (!projectionId && (subjectType ?? "").startsWith("passport:")) {
      sendError(res, "invalid_payload", "This item is content you created; edit it where you made it.");
      return;
    }
    if (projectionId) {
      const owned = await resolveOwnedProjection(sc, auth.user.id, projectionId);
      if (!owned) { sendError(res, "not_found", "Memory not found"); return; }
      subjectType = owned.subjectType ?? subjectType ?? null as any;
      subjectId = owned.subjectId ?? subjectId ?? null as any;
      memoryType = owned.memoryType ?? memoryType;
    }
    const { error } = await sc.from("memory_feedback").insert({
      user_id: auth.user.id,
      kind: "incorrect",
      projection_id: projectionId ?? null,
      memory_type: memoryType ?? null,
      subject_type: subjectType ?? null,
      subject_id: subjectId ?? null,
      corrected_value: correctedValue,
    });
    if (error) {
      if (error.code !== "23505") throw error;
      // The dedupe key in 2183 omits the corrected value and memory type.
      // A duplicate confirms this request only if the stored correction agrees.
      let lookup = sc.from("memory_feedback").select("corrected_value, memory_type")
        .eq("user_id", auth.user.id).eq("kind", "incorrect");
      lookup = projectionId ? lookup.eq("projection_id", projectionId) : lookup.is("projection_id", null);
      lookup = subjectType ? lookup.eq("subject_type", subjectType) : lookup.is("subject_type", null);
      lookup = subjectId ? lookup.eq("subject_id", subjectId) : lookup.is("subject_id", null);
      const prior = await lookup.maybeSingle();
      if (prior.error) throw prior.error;
      if (prior.data?.corrected_value !== correctedValue || prior.data.memory_type !== (memoryType ?? null)) {
        sendError(res, "conflict", "Could not confirm this correction. Reopen your memories before trying again.");
        return;
      }
    }
    res.status(201).json({
      corrected: true,
      correctedValue,
      message: "Recorded. The prior value will no longer be shown and will not be re-derived.",
    });
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/passport/remembers/correct failed");
    sendError(res, "db_error", "Could not record your correction", { exposeDetail: true });
  }
});

// ── §5 "Personal Recaps" + "On This Day" — PRIVATE, owner-only, SHIPS DISABLED ─
// Behind the `memory_recaps` flag (seeded OFF; certification gate). These reuse
// the §12 eligibility core wholesale (memory_remembers_for_user via the windowed
// delegate memory_recaps_for_user, and the §12 source builders) — they invent no
// second allow/deny boundary. Owner-only and session-scoped exactly like §12: a
// smuggled ?user_id= is ignored; the caller is always auth.user.id. Generation is
// READ-ONLY and NEVER auto-publishes. Every read is stateless — eligibility is
// re-checked on each call, so a since-forgotten / made-sensitive / unconsented /
// deleted item drops out. With the flag OFF these return inert and do zero work.

// GET /api/compass/me/recaps?kind=trip|month|year|milestone&tripId=&year=&month=&milestone=
const recapQuerySchema = z.object({
  kind: z.enum(["trip", "month", "year", "milestone"]),
  tripId: z.string().uuid().optional(),
  year: z.coerce.number().int().min(1970).max(3000).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  milestone: z.string().min(1).max(120).optional(),
});
router.get("/compass/me/recaps", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  const parsed = recapQuerySchema.safeParse(req.query);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query"); return; }
  try {
    // auth.user.id is the SESSION identity; any ?user_id= is never read.
    // The route derives "now" from the request time; the service is fully
    // date-injected (tests pass a fixed date).
    const recap = await generateRecap(sc, auth.user.id, {
      kind: parsed.data.kind as RecapKind,
      tripId: parsed.data.tripId,
      year: parsed.data.year,
      month: parsed.data.month,
      milestone: parsed.data.milestone,
      now: new Date(), onReadFailure: (source, reason) => req.log.warn({ source, reason, userId: auth.user.id }, "recaps: a source read failed — listed as unavailable"),
    });
    res.json(recap);
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/recaps failed");
    sendError(res, "db_error", "Could not build your recap", { exposeDetail: true });
  }
});

// GET /api/compass/me/on-this-day — anniversaries of today (same month-day, earlier year).
router.get("/compass/me/on-this-day", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }
  try {
    const surface = await buildOnThisDay(sc, auth.user.id, { now: new Date(), onReadFailure: (source, reason) => req.log.warn({ source, reason, userId: auth.user.id }, "on-this-day: a source read failed — listed as unavailable") });
    res.json(surface);
  } catch (err) {
    req.log.error({ err, userId: auth.user.id }, "compass/me/on-this-day failed");
    sendError(res, "db_error", "Could not load On This Day", { exposeDetail: true });
  }
});

// ── GET /api/compass/me/active-reward ─────────────────────────────────────────
// Returns the authenticated user's active-user tier, earned badges, and a
// plain-English visibility status message. Raw score is never exposed.

const TIER_LABELS: Record<string, string> = {
  active_traveler:           "Active Traveler",
  local_guide:               "Local Guide",
  city_connector:            "City Connector",
  city_ambassador_candidate: "City Ambassador Candidate",
};

function buildVisibilityMessage(tier: string, badges: string[]): string {
  if (badges.includes("safety_champion"))      return "Your safety-first approach is building trust across the community.";
  if (badges.includes("trusted_guide"))        return "Your trusted reviews are helping more travelers discover great places.";
  if (badges.includes("city_ambassador_candidate")) return "You're one of the most active travelers in your city — your posts are reaching a wider audience.";
  if (badges.includes("social_connector"))     return "Your connections are expanding your reach to travelers in your network.";
  if (badges.includes("consistent_explorer"))  return "Your consistent activity is keeping your content visible to nearby travelers.";
  switch (tier) {
    case "city_ambassador_candidate": return "Your activity is reaching a wide audience across the city.";
    case "city_connector":            return "Your helpful posts are reaching more travelers around you.";
    case "local_guide":               return "Keep sharing — your posts are gaining more local visibility.";
    default:                          return "Start posting and connecting to grow your travel visibility.";
  }
}

router.get("/compass/me/active-reward", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const nowIso = new Date().toISOString();
  const [scoreRes, badgeRes] = await Promise.all([
    sc
      .from("compass_active_user_scores")
      .select("tier, boost_visibility_enabled")
      .eq("user_id", user.id)
      .maybeSingle(),
    // Badges are persisted by the reward engine into compass_active_user_badges;
    // derive the badge list from eligible, non-expired rows.
    sc
      .from("compass_active_user_badges")
      .select("badge_type, expires_at")
      .eq("user_id", user.id)
      .eq("eligible", true),
  ]);

  if (scoreRes.error) {
    req.log.warn({ err: scoreRes.error, userId: user.id }, "compass/me/active-reward: read failed");
    sendError(res, "db_error", "Could not load active reward", { exposeDetail: true });
    return;
  }
  if (badgeRes.error) {
    req.log.warn({ err: badgeRes.error, userId: user.id }, "compass/me/active-reward: badge read failed");
    sendError(res, "db_error", "Could not load active reward", { exposeDetail: true });
    return;
  }

  const data   = scoreRes.data;
  const tier   = (data as any)?.tier ?? "active_traveler";
  const badges = [
    ...new Set(
      ((badgeRes.data ?? []) as Array<{ badge_type: string; expires_at: string | null }>)
        .filter((b) => b.badge_type && (!b.expires_at || b.expires_at > nowIso))
        .map((b) => b.badge_type),
    ),
  ];
  const boost  = (data as any)?.boost_visibility_enabled !== false;

  res.json({
    tier,
    tierLabel:         TIER_LABELS[tier] ?? "Active Traveler",
    badges,
    visibilityMessage: buildVisibilityMessage(tier, badges),
    boostEnabled:      boost,
  });
});

// ── GET /api/compass/context ──────────────────────────────────────────────────
// Returns the user's persisted recent context session from compass_recent_context.
// Returns { context: null } when no session exists or the session has expired.

router.get("/compass/context", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const now = new Date().toISOString();
  const { data, error } = await sc
    .from("compass_recent_context")
    .select("context_state, intent_mode, city, country, signals, client_hints, expires_at, updated_at")
    .eq("user_id", user.id)
    .gt("expires_at", now)
    .maybeSingle();

  if (error) {
    req.log.warn({ err: error, userId: user.id }, "compass/context GET: read failed");
    sendError(res, "db_error", "Could not load context", { exposeDetail: true });
    return;
  }

  res.json({ context: data ?? null });
});

// ── POST /api/compass/context ─────────────────────────────────────────────────
// Upserts a context session for the user. TTL is 4 hours from submission.

const contextBodySchema = z.object({
  context_state: z.string().max(60).optional(),
  intent_mode:   z.string().max(60).optional(),
  city:          z.string().max(200).optional(),
  country:       z.string().max(200).optional(),
  signals:       z.record(z.unknown()).optional(),
  client_hints:  z.record(z.unknown()).optional(),
});

router.post("/compass/context", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = contextBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 4 * 60 * 60 * 1_000).toISOString();

  const { error } = await sc
    .from("compass_recent_context")
    .upsert(
      {
        user_id:       user.id,
        context_state: parsed.data.context_state ?? "normal",
        intent_mode:   parsed.data.intent_mode   ?? "explore_now",
        city:          parsed.data.city          ?? null,
        country:       parsed.data.country       ?? null,
        signals:       parsed.data.signals       ?? {},
        client_hints:  parsed.data.client_hints  ?? {},
        expires_at:    expiresAt,
        updated_at:    now.toISOString(),
      },
      { onConflict: "user_id" },
    );

  if (error) {
    req.log.warn({ err: error, userId: user.id }, "compass/context POST: upsert failed");
    sendError(res, "db_error", "Could not save context", { exposeDetail: true });
    return;
  }

  res.status(201).json({ ok: true, expires_at: expiresAt });
});

// ── DELETE /api/compass/context ───────────────────────────────────────────────
// Clears the user's persisted context session (e.g., on logout / mode reset).

router.delete("/compass/context", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { error } = await sc
    .from("compass_recent_context")
    .delete()
    .eq("user_id", user.id);

  if (error) {
    req.log.warn("compass/context DELETE: delete failed");
    sendError(res, "db_error", "Could not delete context", { exposeDetail: true });
    return;
  }

  // Also reset feedback-derived ranking signals (category weights + ignored items)
  // so the feed starts fresh. Interests and travel style (user-authored) are
  // preserved — only machine-learned penalty/boost signals are cleared.
  let resetComplete = false;
  try {
    const { error: resetError } = await sc
      .from("compass_user_preferences")
      .update({ category_weights: {}, ignored_item_ids: [] })
      .eq("user_id", user.id);
    resetComplete = resetError === null && await forgetAppliedNudges(sc, user.id);
  } catch {
    resetComplete = false;
  }
  // Even an incomplete reset already changed the stored context.
  invalidateCompassProfile(user.id);
  await invalidateCompassFeed(sc, user.id, "context_reset");
  if (!resetComplete) {
    req.log.warn("compass/context DELETE: preference reset failed");
    sendError(res, "degraded_unavailable", "Personalisation reset incomplete. Please retry.");
    return;
  }

  res.status(200).json({ ok: true });
});

// ── GET /api/compass/settings ─────────────────────────────────────────────────
// Returns the user's Compass privacy/data-use settings from compass_settings.
// On first access, returns the default settings (all enabled).

const DEFAULT_COMPASS_SETTINGS = {
  use_location:                true,
  use_chosen_city:             true,
  use_trip_data:               true,
  use_saved_items:             true,
  use_history:                 true,
  show_buddy_recommendations:  true,
  show_people_recommendations: true,
  allow_smart_notifications:   true,
  onboarding_completed:        false,
};

const SETTINGS_SELECT_COLS =
  "use_location, use_chosen_city, use_trip_data, use_saved_items, use_history, " +
  "show_buddy_recommendations, show_people_recommendations, allow_smart_notifications, " +
  "onboarding_completed, onboarding_completed_at, updated_at";

router.get("/compass/settings", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const [settingsResult, locResult] = await Promise.all([
    sc.from("compass_settings").select(SETTINGS_SELECT_COLS).eq("user_id", user.id).maybeSingle(),
    sc.from("user_location_state").select("city").eq("user_id", user.id).maybeSingle(),
  ]);
  const { data, error } = settingsResult;

  if (error) {
    req.log.warn("compass/settings GET: read failed");
    sendError(res, "db_error", "Could not load settings", { exposeDetail: true });
    return;
  }

  // Include current_city (from user_location_state) so mobile clients can
  // use it as a real city signal (e.g., cold-start onboarding gate).
  const settingsBase = (data ?? { user_id: user.id, ...DEFAULT_COMPASS_SETTINGS }) as Record<string, unknown>;
  const settingsPayload = {
    ...settingsBase,
    current_city: locResult.data?.city ?? null, ...(locResult.error ? { current_city_unavailable: true } : {}), // unread is not "no city"
  };
  res.json({ settings: settingsPayload, stored: data != null });
});

// ── PATCH /api/compass/settings ───────────────────────────────────────────────
// Partially updates the user's Compass privacy/data-use settings.

const patchSettingsSchema = z.object({
  use_location:                z.boolean().optional(),
  use_chosen_city:             z.boolean().optional(),
  use_trip_data:               z.boolean().optional(),
  use_saved_items:             z.boolean().optional(),
  use_history:                 z.boolean().optional(),
  show_buddy_recommendations:  z.boolean().optional(),
  show_people_recommendations: z.boolean().optional(),
  allow_smart_notifications:   z.boolean().optional(),
  onboarding_completed:        z.boolean().optional(),
});

const feedPrivacySchema = patchSettingsSchema.omit({ onboarding_completed: true })
  .required().extend({ updated_at: z.string().min(1) });

router.patch("/compass/settings", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const { user } = auth;

  const parsed = patchSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  if (Object.keys(parsed.data).length === 0) {
    sendError(res, "invalid_payload", "No settings fields provided");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const upsertData: Record<string, unknown> = {
    user_id:    user.id,
    ...parsed.data,
    updated_at: new Date().toISOString(),
  };

  // When marking onboarding complete, stamp the timestamp
  if (parsed.data.onboarding_completed === true) {
    upsertData["onboarding_completed_at"] = new Date().toISOString();
  }

  const { error } = await sc
    .from("compass_settings")
    .upsert(upsertData, { onConflict: "user_id" });

  if (error) {
    req.log.warn("compass/settings PATCH: upsert failed");
    sendError(res, "db_error", "Could not save settings", { exposeDetail: true });
    return;
  }

  invalidateCompassProfile(user.id);
  await invalidateCompassFeed(sc, user.id, "settings_changed");

  // A committed write only establishes the submitted fields. Never infer other
  // privacy choices from first-access defaults if the full read is unavailable.
  const { data: updated, error: readBackErr } = await sc
    .from("compass_settings")
    .select(SETTINGS_SELECT_COLS)
    .eq("user_id", user.id)
    .maybeSingle();
  if (readBackErr || !updated) {
    req.log.warn("compass/settings PATCH: saved, but settings unavailable");
    res.json({ settings: parsed.data, refreshRequired: true });
    return;
  }
  res.json({ settings: updated });
});

// ── POST /api/compass/analytics ───────────────────────────────────────────────
// Writes a lightweight client-side analytics event to compass_analytics_events.
// Accepted events: compass_card_viewed, compass_card_tapped,
//   compass_feedback_submitted, compass_settings_changed,
//   compass_onboarding_completed, compass_onboarding_skipped.
// Private fields (coordinates, PII) are stripped before write.

const ALLOWED_ANALYTICS_EVENTS = [
  "compass_card_viewed",
  "compass_card_tapped",
  "compass_feedback_submitted",
  "compass_settings_changed",
  "compass_onboarding_completed",
  "compass_onboarding_skipped",
] as const;

const analyticsBodySchema = z.object({
  event_name:             z.enum(ALLOWED_ANALYTICS_EVENTS),
  compass_engine_version: z.string().max(40).optional(),
  item_id:                z.string().max(255).optional(),
  item_type:              z.string().max(60).optional(),
  section_name:           z.string().max(80).optional(),
  city:                   z.string().max(200).optional(),
  metadata:               z.record(z.unknown()).optional(),
});

router.post("/compass/analytics", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = analyticsBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // Strip any private/sensitive keys from metadata before persisting
  const safeMetadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data.metadata ?? {})) {
    const lower = k.toLowerCase();
    if (lower.includes("lat") || lower.includes("lng") || lower.includes("location") ||
        lower.includes("coord") || lower.includes("email") || lower.includes("phone") ||
        lower.includes("token") || lower.includes("password")) {
      continue;
    }
    safeMetadata[k] = v;
  }

  sc.from("compass_analytics_events")
    .insert({
      user_id:                user.id,
      event_name:             parsed.data.event_name,
      compass_engine_version: parsed.data.compass_engine_version ?? "1.0",
      item_id:                parsed.data.item_id ?? null,
      item_type:              parsed.data.item_type ?? null,
      section_name:           parsed.data.section_name ?? null,
      city:                   parsed.data.city ?? null,
      metadata:               safeMetadata,
    })
    .then(undefined, (err: unknown) => {
      req.log?.warn({ err }, "compass/analytics: insert failed");
    });

  res.status(202).json({ ok: true });
});

// ── POST /api/compass/signals/search ─────────────────────────────────────────
// Fire-and-forget search-signal ingestion.
// Nudges compass_user_preferences.category_weights (+1) for the searched
// category so subsequent For You / Compass feeds reflect search intent.
// Always returns { ok: true } — never blocks the caller.

const searchSignalBodySchema = z.object({
  /** Raw search query text (used for logging; not stored verbatim). */
  query:    z.string().min(1).max(500),
  /** City / destination context of the search (optional). */
  city:     z.string().max(200).optional().nullable(),
  /**
   * Discovery category the user searched within, e.g. "food", "nightlife".
   * When present and not "for_you" / "all", the weight for this category
   * is nudged +1 (clamped to ±10, matching the outcome-feedback nudge size).
   */
  category: z.string().max(100).optional().nullable(),
});

router.post("/compass/signals/search", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = searchSignalBodySchema.safeParse(req.body);
  if (!parsed.success) {
    // Best-effort endpoint — invalid body is not an error the client needs to retry.
    res.status(202).json({ ok: true });
    return;
  }

  const { category } = parsed.data;

  // Respond immediately — weight nudge runs detached so the search flow is never blocked.
  res.status(202).json({ ok: true });

  // Only nudge weights for explicit, non-personalised categories.
  if (!category || category === "for_you" || category === "all") return;

  const sc = getServiceClient();
  if (!sc) return;

  (async () => {
    try {
      // This is a read-modify-WRITE of the whole category_weights map. An
      // unreadable compass_user_preferences resolves as `{ data: null }`, the
      // same shape a user with no preferences row gives, so `?? {}` would make
      // the upsert below overwrite EVERY learned category weight this user has
      // accumulated with a single `{ [category]: 1 }` — destroying their
      // personalisation permanently on a transient read failure. A skipped
      // nudge costs one +1; a clobbered map cannot be recovered.
      const { data, error: readErr } = await sc
        .from("compass_user_preferences")
        .select("category_weights")
        .eq("user_id", user.id)
        .maybeSingle();
      if (readErr) {
        req.log?.warn({ err: readErr, userId: user.id, category }, "compass/signals/search: weights unreadable; skipping nudge rather than clobbering the map");
        return;
      }
      const weights: Record<string, number> =
        ((data as any)?.category_weights as Record<string, number>) ?? {};
      // Nudge +1 toward the searched category, clamped to [-10, +10].
      const prevWeight = weights[category] ?? 0;
      weights[category] = Math.max(-10, Math.min(10, prevWeight + 1));
      // Track only the effective delta: when the weight was already at +10 the
      // clamp means appliedDelta=0 and we must NOT log it — search_weight must
      // reflect real contribution, never clamped-out attempts.
      const appliedDelta = weights[category] - prevWeight;
      const { error } = await sc
        .from("compass_user_preferences")
        .upsert(
          { user_id: user.id, category_weights: weights, updated_at: new Date().toISOString() },
          { onConflict: "user_id" },
        );
      if (!error) {
        req.log?.debug(
          { userId: user.id, category, newWeight: weights[category], appliedDelta },
          "compass/signals/search: category weight nudged",
        );
        // Record the effective nudge in the search-signal decay log so the
        // profile service can time-decay this contribution after
        // SEARCH_SIGNAL_DECAY_DAYS.  logSearchNudge is a no-op when
        // appliedDelta=0 (weight was already at the ±10 clamp).
        await logSearchNudge(sc, user.id, category, appliedDelta);
      }
    } catch (err) {
      req.log?.warn({ err }, "compass/signals/search: weight nudge failed (non-fatal)");
    }
  })();
});

// ── POST /api/compass/report ──────────────────────────────────────────────────
// Dedicated abuse report endpoint for Compass recommendations.
// Writes to compass_feedback (action=report) and triggers the abuse scanner.

const reportBodySchema = z.object({
  recommendationId: z.string().min(1),
  itemId:           z.string().min(1),
  itemType:         z.string().min(1).max(60),
  targetUserId:     z.string().uuid().optional(),
  reason:           z.enum([
    "spam", "inappropriate", "dangerous", "misleading",
    "harassment", "fake_profile", "other",
  ]),
  details:          z.string().max(500).optional(),
});

router.post("/compass/report", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = reportBodySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const { error } = await sc
    .from("compass_feedback")
    .insert({
      user_id:           user.id,
      item_id:           parsed.data.itemId,
      item_type:         parsed.data.itemType,
      action:            "report",
      recommendation_id: parsed.data.recommendationId,
      metadata: {
        reason:       parsed.data.reason,
        details:      parsed.data.details ?? null,
        targetUserId: parsed.data.targetUserId ?? null,
      },
    });

  if (error) {
    req.log.warn({ err: error, userId: user.id }, "compass/report: insert failed");
    sendError(res, "db_error", "Could not save report", { exposeDetail: true });
    return;
  }

  // Trigger immediate abuse scan when target user is known
  if (parsed.data.targetUserId) {
    triggerOnDemandScan(parsed.data.targetUserId);
  }

  req.log?.info(
    { userId: user.id, itemId: parsed.data.itemId, reason: parsed.data.reason },
    "compass/report: submitted",
  );

  res.status(201).json({ ok: true });
});

// ── GET /api/compass/recommendations ─────────────────────────────────────────
// Returns up to `limit` Compass recommendations for a given surface.
// Used by the Search screen when results are empty (surface=search), the trip
// detail screen (surface=trip), the Passport tab (surface=passport), and other
// surfaces that need a quick recommendation list without the full feed pipeline.
//
// Query params:
//   surface   — "search" | "discovery" | "for_you" | "trip" | "passport" (default: "for_you")
//   q         — what is asked. Used for surface "map" only: kinds, words, a city and a time (compass/CompassQuestion.ts)
//   city      — override the user's current city
//   limit     — max items to return (default 6, max 20)
//   startDate — ISO date string for trip surface date-range filter (inclusive)
//   endDate   — ISO date string for trip surface date-range filter (inclusive)

const recommendationsQuerySchema = z.object({
  surface:   z.string().max(40).optional(),
  q:         z.string().max(400).optional(),
  city:      z.string().max(200).optional(),
  limit:     z.coerce.number().int().min(1).max(20).default(6),
  startDate: z.string().max(30).optional(),
  endDate:   z.string().max(30).optional(),
  tripId:    z.string().uuid().optional(),
  sessionId: z.string().max(100).optional(),
  // §13 TemporaryIntent addend (Table 9). The client's IntentRankingContext,
  // flattened onto the query string. All optional: a request with no live
  // intent simply omits them, and CompassTemporaryIntent.parseTemporaryIntent
  // re-checks the horizon fail-closed. `intent` is validated as a real map
  // intent kind THERE, not here, so an off-vocabulary value is ignored (no
  // intent) rather than rejecting the whole recommendations request.
  intent:         z.string().max(40).optional(),
  intentEnergy:   z.coerce.number().min(0).max(1).optional(),
  intentNovelty:  z.coerce.number().min(0).max(1).optional(),
  intentExpiresAt: z.string().max(40).optional(),
});

router.get("/compass/recommendations", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const parsed = recommendationsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid query");
    return;
  }

  const {
    surface = "for_you", q, city, limit, startDate, endDate, tripId, sessionId,
    intent, intentEnergy, intentNovelty, intentExpiresAt,
  } = parsed.data;
  // Preserve a client-supplied sessionId for funnel grouping; otherwise mint
  // one for this request batch so every skip-ranking pipeline below still
  // logs an attributable session_id instead of silently dropping it.
  const effectiveSessionId = sessionId ?? randomUUID();
  const nowMs = Date.now();

  // §13 TemporaryIntent (Table 9). Parsed and expiry-re-checked fail-closed —
  // null unless the client sent a live, well-formed, unexpired intent. It is a
  // request-scoped addend to ranking, never merged into the stored profile.
  const temporaryIntent = parseTemporaryIntent(
    { intent, intentEnergy, intentNovelty, intentExpiresAt },
    nowMs,
  );

  // Feature-flag gate — silently return empty list when Compass is off.
  const enabled = await isCompassEnabled(sc);
  if (!enabled) {
    res.json({ recommendations: [], surface });
    return;
  }

  try {
    // ── surface=buddy ─────────────────────────────────────────────────────────
    // Separate query pipeline — skip the full Compass feed entirely.
    if (surface === "buddy") {
      const profile = await getCompassProfile(sc, user.id);
      // Settings gate (defense-in-depth; frontend also checks before calling)
      const { data: settingsRow } = await sc
        .from("compass_settings")
        .select("show_buddy_recommendations")
        .eq("user_id", user.id)
        .maybeSingle();
      if (settingsRow && (settingsRow as any).show_buddy_recommendations === false) {
        res.json({ recommendations: [], surface, disabled: true });
        return;
      }

      // Bidirectional block set — fail-closed: any error returns empty list
      const buddyBlockedIds = new Set<string>();
      try {
        // census-telegraph T220: the shared reader — the same whole-list read
        // in both directions. It never rejects: a returned error, a thrown read
        // and a non-list answer are all `ok: false`.
        const blocks = await readBlockExclusions(sc, user.id);
        if (!blocks.ok) {
          res.json({ recommendations: [], surface, error: "block_check_failed" });
          return;
        }
        // Every counter-party of a block row touching the viewer, either way —
        // the set the loop that stood here built from `blocker_id` /
        // `blocked_id`.
        for (const id of blocks.ids) buddyBlockedIds.add(id);
      } catch {
        res.json({ recommendations: [], surface, error: "block_check_failed" });
        return;
      }

      const effectiveCity = city ?? profile.currentCity ?? null;

      // Rent-a-Buddy is a real-world meetup service — a buddy in another
      // city can never actually be booked "today" by this viewer. The
      // directory (rent-a-buddy/search) already scopes to the viewer's
      // city; Compass must agree, or it advertises buddies the directory
      // (correctly) says don't exist here. No effectiveCity => no
      // recommendations, matching the directory's "enter a city" state.
      if (!effectiveCity) {
        res.json({ recommendations: [], surface, sessionId: effectiveSessionId });
        return;
      }

      const { data: buddyRows, error: buddyError } = await sc
        .from("rent_buddy_profiles")
        .select(
          "id, user_id, display_name, city, country, categories, languages, " +
          "hourly_rate_usd, status, verified, average_rating, review_count, " +
          "cover_photo_url, admin_status, risk_hold",
        )
        .eq("status", "active")
        .ilike("city", effectiveCity);

      const ADULT_CATS = new Set(["escort", "adult", "dating", "romantic", "sexual"]);

      // Pre-filter candidates before availability lookup
      const candidateBuddies = await offersThatHold(sc, user.id, "buddy", buddyError ? null : ((buddyRows ?? []) as any[]).filter((b) =>
        b.verified &&
        !buddyBlockedIds.has(b.user_id) &&
        b.admin_status === "active" &&
        !b.risk_hold &&
        !((b.categories ?? []) as string[]).map((c: string) => c.toLowerCase()).some((c: string) => ADULT_CATS.has(c))
      ), (b) => b.user_id, (b) => ({ kind: "buddy", authorId: b.user_id, labels: [b.categories] }));
      if (!candidateBuddies) { sendError(res, "degraded_unavailable", "Could not load the Buddies."); return; }
      // Fetch availability for ALL candidates BEFORE scoring so it influences rank
      type AvailStatus = "available_today" | "available_this_week" | "not_available";
      const availMap = new Map<string, AvailStatus>();
      for (const b of candidateBuddies) availMap.set(b.id, "not_available");
      if (candidateBuddies.length > 0) {
        const nowDate     = new Date(nowMs);
        const todayStr    = nowDate.toISOString().slice(0, 10);
        const nextWeekStr = new Date(nowDate.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
        const { data: availRows } = await sc
          .from("rent_buddy_availability")
          .select("buddy_id, date")
          .in("buddy_id", candidateBuddies.map((b: any) => b.id))
          .eq("is_available", true)
          .gte("date", todayStr)
          .lte("date", nextWeekStr);
        for (const r of (availRows ?? []) as any[]) {
          if (r.date === todayStr) {
            availMap.set(r.buddy_id, "available_today");
          } else if (availMap.get(r.buddy_id) !== "available_today") {
            availMap.set(r.buddy_id, "available_this_week");
          }
        }
      }

      type BuddyEntry = {
        id: string; userId: string; score: number;
        reasonCode: string; row: any;
      };
      const scoredBuddies: BuddyEntry[] = [];

      for (const b of candidateBuddies) {
        let score = 0;

        const availStatus = availMap.get(b.id) ?? "not_available";
        const cats = ((b.categories ?? []) as string[]).map((c: string) => c.toLowerCase());

        // Availability bonus (top-tier ranking signal — today > this week)
        if (availStatus === "available_today")          score += 35;
        else if (availStatus === "available_this_week") score += 20;

        // City match (25 pts)
        if (effectiveCity && b.city &&
            b.city.toLowerCase() === effectiveCity.toLowerCase()) score += 25;

        // Trust proxy: verified + rating + review volume
        if (b.verified) score += 20;
        score += ((b.average_rating ?? 0) / 5) * 15;
        score += Math.min(b.review_count ?? 0, 10);

        // Language overlap (10 pts)
        const bLangs = ((b.languages ?? []) as string[]).map((l: string) => l.toLowerCase());
        const vLangs = (profile.spokenLanguages ?? profile.preferredLanguages ?? []).map((l: string) => l.toLowerCase());
        if (vLangs.length > 0 && bLangs.some((l: string) => vLangs.includes(l))) score += 10;

        // Category overlap with viewer travel styles (10 pts)
        const vStyles = (profile.travelStyles ?? []).map((s: string) => s.toLowerCase());
        const catOverlap = cats.filter((c: string) => vStyles.includes(c));
        if (catOverlap.length > 0) score += 10;

        // Reason code — availability takes priority over city; "city_match" ≠ "available"
        let reasonCode = "verified_buddy";
        if (availStatus === "available_today") {
          reasonCode = "available_today";
        } else if (availStatus === "available_this_week") {
          reasonCode = "available_this_week";
        } else if (effectiveCity && b.city &&
                   b.city.toLowerCase() === effectiveCity.toLowerCase()) {
          reasonCode = "city_match";
        } else if (catOverlap.length > 0) {
          reasonCode = `category_${catOverlap[0]}`;
        } else if (vLangs.length > 0 && bLangs.some((l: string) => vLangs.includes(l))) {
          reasonCode = "language_match";
        }

        scoredBuddies.push({ id: b.id, userId: b.user_id, score, reasonCode, row: b });
      }

      scoredBuddies.sort((a, b) => b.score - a.score);

      const buddyRecommendations = scoredBuddies.slice(0, limit).map((s) => ({
        id:       s.id,
        type:     "buddy",
        category: ((s.row.categories ?? []) as string[])[0] ?? "city",
        title:    s.row.display_name ?? null,
        reason:   buildBuddyReasonText(s.reasonCode, s.row.city ?? effectiveCity, {
          languages: s.row.languages,
        }),
        city:     s.row.city ?? effectiveCity ?? null,
        data: {
          userId:             s.userId,
          verified:           s.row.verified,
          averageRating:      s.row.average_rating ?? null,
          reviewCount:        s.row.review_count ?? 0,
          languages:          s.row.languages ?? [],
          categories:         s.row.categories ?? [],
          coverPhotoUrl:      s.row.cover_photo_url ?? null,
          hourlyRateUsd:      s.row.hourly_rate_usd ?? null,
          availabilityStatus: (availMap.get(s.id) ?? "not_available") as AvailStatus,
          reasonCode:         s.reasonCode,
        },
      }));

      void logCompassImpression(buddyRecommendations, user.id, effectiveSessionId);
      res.json({ recommendations: buddyRecommendations, surface, sessionId: effectiveSessionId });
      return;
    }

    // ── surface=traveler ──────────────────────────────────────────────────────
    if (surface === "traveler") {
      const profile = await getCompassProfile(sc, user.id);
      const { data: travSettingsRow, error: settingsError } = await sc
        .from("compass_settings")
        .select("show_people_recommendations")
        .eq("user_id", user.id)
        .maybeSingle();
      // A missing row gets the existing account default. A failed read cannot
      // establish that the viewer permits people recommendations.
      if (settingsError || (travSettingsRow && typeof travSettingsRow.show_people_recommendations !== "boolean")) {
        sendError(res, "degraded_unavailable", "Could not check people recommendations.");
        return;
      }
      if (travSettingsRow?.show_people_recommendations === false) {
        res.json({ recommendations: [], surface, disabled: true });
        return;
      }

      // Bidirectional block set — fail-closed: any error returns empty list
      const travBlockedIds = new Set<string>();
      try {
        // census-telegraph T220: the shared reader — the same whole-list read
        // in both directions. It never rejects: a returned error, a thrown read
        // and a non-list answer are all `ok: false`.
        const blocks = await readBlockExclusions(sc, user.id);
        if (!blocks.ok) {
          res.json({ recommendations: [], surface, error: "block_check_failed" });
          return;
        }
        // Every counter-party of a block row touching the viewer, either way —
        // the set the loop that stood here built from `blocker_id` /
        // `blocked_id`.
        for (const id of blocks.ids) travBlockedIds.add(id);
      } catch {
        res.json({ recommendations: [], surface, error: "block_check_failed" });
        return;
      }

      const effectiveCity = city ?? profile.currentCity ?? null;

      // §35 / census-compass CP-02 — this is the RANKING read, and only that.
      // The person-identity columns this list used to select (`username`,
      // `display_name`, `name`, `avatar_url`, `show_profile_picture_publicly`)
      // are deliberately gone: WHO these people are is answered further down by
      // the Passport `discovery_card` consumer projection — the same projection
      // GET /compass/people/:userId/passport serves — so Compass consumes its
      // Passport variant instead of rebuilding identity independently.
      //
      // What stays is what RANKS a candidate, and ranking runs over a pool far
      // wider than the page, which cannot afford a per-person projection.
      // `verified` is in that set as a +10 ranking term only; the verified BADGE
      // the client renders comes from the projection, never from this column.
      const { data: travelerRows } = await sc
        .from("profiles")
        .select(
          "id, home_city, spoken_languages, interests, verified, " +
          "account_status, is_private, passport_visibility, created_at",
        )
        .neq("id", user.id)
        .in("account_status", ["active"])
        .limit(50);

      // Pre-filter blocked users to obtain candidate IDs for batch signal queries
      const travSuggestable = await onlySuggestable(sc, user.id, (await keepRecommendations(sc, user.id, (travelerRows ?? []) as any[], (p) => ({ kind: "user", authorId: p.id }))).filter((p) => !travBlockedIds.has(p.id)), (p) => ({ type: "traveler", personId: p.id }));
      const { people: travCandidates, reserved } = await travellersAsTold(sc, user.id, travSuggestable);
      const travCandidateIds = travCandidates.map((p: any) => p.id as string);
      // ── Mutual connections (batch) ──────────────────────────────────────────
      // People who both the viewer and the traveler follow
      const mutualCountMap = new Map<string, number>();
      if (travCandidateIds.length > 0) {
        const { data: aliceFollowRows } = await sc
          .from("user_follows")
          .select("following_id")
          .eq("follower_id", user.id);
        const aliceFollowsSet = new Set<string>(
          ((aliceFollowRows ?? []) as any[]).map((r: any) => r.following_id as string),
        );
        if (aliceFollowsSet.size > 0) {
          const { data: mutualRows } = await sc
            .from("user_follows")
            .select("follower_id, following_id")
            .in("following_id", travCandidateIds)
            .in("follower_id", [...aliceFollowsSet]);
          for (const r of (mutualRows ?? []) as any[]) {
            mutualCountMap.set(r.following_id, (mutualCountMap.get(r.following_id) ?? 0) + 1);
          }
        }
      }

      // ── Upcoming destination overlap (batch) ────────────────────────────────
      // Travelers heading to the same cities as the viewer's upcoming trips
      const destOverlapSet = new Set<string>();
      if (travCandidateIds.length > 0) {
        const nowStr = new Date(nowMs).toISOString().slice(0, 10);
        // census-compass CT-02: the viewer's own trips come from Trips' typed trip-row
        // projection. Unread stays what it always was here: no overlap signal (the
        // raw read bound no error, so a failure already meant an empty set).
        const aliceTripRows = acceptedTripRows(await buildTripCompassOwnedTripsProjection(sc, user.id, {
          statuses: ["upcoming", "active"], endingOnOrAfter: nowStr,
        })) ?? [];
        const aliceDestinations = new Set<string>(
          aliceTripRows
            .map((t) => t.destinationCity?.toLowerCase().trim() ?? "")
            .filter(Boolean),
        );
        if (aliceDestinations.size > 0) {
          const travTripRows = acceptedTripRows(await buildTripCompassTripsByOwnersProjection(sc, user.id, travCandidateIds, {
            statuses: ["upcoming", "active"],
            // `trip_visibility` is an ENUM: public | buddies | invite | private.
            // "friends" is NOT a label (that is `event_visibility`'s
            // `friends_only`, a different enum on a different table — see
            // mapSearch.ts:88, which is correct). Postgres rejects an unknown
            // enum literal outright (22P02), so this read once failed WHOLE and the
            // traveller destination-overlap match signal was inert. Trips now
            // refuses an unknown label before it reads (TRIP_VISIBILITY_LABELS).
            visibilities: ["public", "buddies"],
            endingOnOrAfter: nowStr,
          })) ?? [];
          const sameWay = (city: string | null | undefined) => aliceDestinations.has(city?.toLowerCase().trim() ?? "");
          const theirs = new Map(travTripRows.filter((t) => sameWay(t.destinationCity) && !reserved.has(t.ownerId as string)).map((t) => [t.id, [t.ownerId as string]]));
          // The trip's own page and the person's choices say which of them count (domain/trips/policies/comingTripsTold.ts).
          for (const t of await comingTripsTold(sc, user.id, theirs, nowStr)) if (sameWay(t.city)) for (const id of t.people) destOverlapSet.add(id);
          // (A trip the projection could not read, or whose envelope it refused, adds no overlap.)
        }
      }

      type TravelerEntry = {
        id: string; score: number; reasonCode: string;
        sharedInterests: string[]; row: any;
        /** §8 explicit current intents this viewer and this traveler share. */
        sharedExplicitIntents: string[];
        /** The bounded §8 boost actually added to `score` (0 when none). */
        intentBoost: number;
      };
      const scoredTravelers: TravelerEntry[] = [];

      for (const p of travCandidates) {
        let score = 0;

        // Mutual connections (20 pts max — capped at 5 shared connections × 4 pts)
        const mutualCount = mutualCountMap.get(p.id) ?? 0;
        score += Math.min(mutualCount * 4, 20);

        // Destination overlap (15 pts — heading to the same city)
        if (destOverlapSet.has(p.id)) score += 15;

        // Shared GENERIC interest overlap, through Passport's exported weight.
        //
        // Passport `:94` (census-compass CP-01) requires explicit current intent
        // to be weighted ABOVE generic interests. That comparison is only
        // meaningful if both sides are on one scale, so this term is no longer a
        // local `overlapRatio * 30`: it is `genericInterestWeight` from the same
        // module that exports `explicitIntentBoost`, whose per-match and cap
        // values are chosen so one explicit match always outweighs one generic
        // one (4 vs 12 per match; 16 vs 36 capped). The person card and the
        // ranking now read one truth, which is what the §35 comment on
        // GET /compass/people/:userId/passport already claimed.
        const pInterests = ((p.interests ?? []) as string[]).map((i: string) => i.toLowerCase());
        const vStyles    = (profile.travelStyles ?? []).map((s: string) => s.toLowerCase());
        const sharedInterests = pInterests.filter((i: string) => vStyles.includes(i));
        score += genericInterestWeight(sharedInterests.length);

        // City overlap (20 pts)
        if (effectiveCity && p.home_city &&
            p.home_city.toLowerCase() === effectiveCity.toLowerCase()) score += 20;

        // Language match (15 pts)
        const pLangs = ((p.spoken_languages ?? []) as string[]).map((l: string) => l.toLowerCase());
        const vLangs = (profile.spokenLanguages ?? profile.preferredLanguages ?? []).map((l: string) => l.toLowerCase());
        if (vLangs.length > 0 && pLangs.some((l: string) => vLangs.includes(l))) score += 15;

        // Activity freshness proxy via created_at (10 pts max)
        if (p.created_at) {
          const ageDays = (nowMs - new Date(p.created_at).getTime()) / 86_400_000;
          score += Math.max(0, 10 * Math.pow(2, -ageDays / 90));
        }

        // Verified (10 pts)
        if (p.verified) score += 10;

        // Reason code — mutual > destination > interests > city > language
        let reasonCode = "similar_interests"; // the only one of a person who is `reserved`
        if (mutualCount > 0 && !reserved.has(p.id)) {
          reasonCode = "mutual_connections";
        } else if (destOverlapSet.has(p.id)) {
          reasonCode = "destination_overlap";
        } else if (sharedInterests.length > 0) {
          reasonCode = "shared_interests";
        } else if (effectiveCity && p.home_city &&
                   p.home_city.toLowerCase() === effectiveCity.toLowerCase()) {
          reasonCode = "city_overlap";
        } else if (vLangs.length > 0 && pLangs.some((l: string) => vLangs.includes(l))) {
          reasonCode = "language_match";
        }

        scoredTravelers.push({
          id:              p.id,
          score,
          reasonCode,
          sharedInterests: sharedInterests.slice(0, 3),
          row:             p,
          sharedExplicitIntents: [],
          intentBoost:     0,
        });
      }

      scoredTravelers.sort((a, b) => b.score - a.score);

      // Passport `:94` / §8 — the explicit-intent pass runs on a POOL wider than
      // the page so an explicit match can promote someone the generic score put
      // just below the fold, and bounded so a rare, real signal cannot turn one
      // list request into fifty window reads. `readVisibleExplicitIntent` is one
      // read per candidate and there is no batch variant to consume; 24 is the
      // ceiling, and the whole pass is skipped entirely unless the VIEWER has an
      // explicit, open-to-plans window of their own — with no viewer intent the
      // overlap is empty for everyone and every boost is zero, so the reads
      // would buy nothing. Ordering therefore changes only when an explicit
      // window exists on both sides, which is §8's own condition.
      const INTENT_POOL_MAX = 24;
      const intentPool  = scoredTravelers.slice(0, Math.min(Math.max(limit * 2, limit), INTENT_POOL_MAX));
      const poolTravIds = intentPool.map((s) => s.id);

      // Batch-check which travelers the viewer already follows
      const followingSet  = new Set<string>();
      const followedBySet = new Set<string>(); // travelers who follow the viewer (D-103)
      const requestedSet  = new Set<string>();
      if (poolTravIds.length > 0) {
        const { data: followRows } = await sc
          .from("user_follows")
          .select("following_id")
          .eq("follower_id", user.id)
          .in("following_id", poolTravIds);
        for (const r of (followRows ?? []) as any[]) followingSet.add(r.following_id);
        // D-103 (verifier F2 on dc0107eda5): the OTHER edge — which of these travelers follow the viewer — so a
        // `followers` window is read against a mutual follow, as on every other surface. An unread edge is no edge.
        const { data: followedByRows, error: followedByErr } = await sc
          .from("user_follows")
          .select("follower_id")
          .eq("following_id", user.id)
          .in("follower_id", poolTravIds);
        if (followedByErr) req.log?.warn({ err: followedByErr }, "compass travelers: follower edges unreadable — reading windows as one-way (narrower)");
        else for (const r of (followedByRows ?? []) as any[]) followedBySet.add(r.follower_id);
        // (A friend set was read here for the window relationship; since D-103 a
        // window's audience is the follow edges alone, so it is no longer read.)

        // For private profiles not yet followed, check for a pending follow request
        const privateUnfollowed = intentPool
          .filter((s) => s.row.is_private && !followingSet.has(s.id))
          .map((s) => s.id);
        if (privateUnfollowed.length > 0) {
          const { data: reqRows } = await sc
            .from("friend_requests")
            .select("recipient_id")
            .eq("requester_id", user.id)
            .eq("status", "pending")
            .in("recipient_id", privateUnfollowed);
          for (const r of (reqRows ?? []) as any[]) requestedSet.add(r.recipient_id);
        }
      }

      // ── Passport `:94` / §8 — explicit current intent, weighted ABOVE the
      //    generic interest term (census-compass CP-01) ─────────────────────
      //
      // As found, this list scored `sharedInterests` and read no availability
      // window at all, while `get_travel_compatibility` — the OTHER people-
      // ranking surface in Compass — already read both parties' explicit
      // windows through this exact seam. One surface honoured `:94` and the
      // other did not. Both now read `readVisibleExplicitIntent`, at the
      // visibility the viewer is actually entitled to, and add the same bounded
      // `explicitIntentBoost`.
      //
      // Fail-quiet by construction: `readVisibleExplicitIntent` never throws and
      // a degraded read yields no windows, which yields no overlap, which yields
      // a zero boost — the list falls back to exactly its previous ordering
      // rather than to a wrong one.
      const nowMsIntent = Date.now();
      const viewerIntentRead = await readVisibleExplicitIntent(sc, user.id, "self", nowMsIntent);
      if (viewerIntentRead.intents.length > 0 && intentPool.length > 0) {
        const reads = await Promise.all(
          intentPool.filter((entry) => !reserved.has(entry.id)).map(async (entry) => {
            // The window-visibility relationship the viewer actually has with
            // this traveler, from the two follow edges (lead ruling D-103; verifier
            // F2 on dc0107eda5): mutual admits a `followers` window, the traveler
            // following the viewer a `following` one. A friendship is not a follow
            // edge, and anything not provable reads as `public` — under-reading,
            // the safe direction for someone else's availability. The RAW edges go
            // in (verifier F1 on 1a0f6b7219), the same input every surface reads;
            // the traveler-follows-viewer edge is the second read above, and an
            // unread edge is no edge.
            const edges = { viewerFollowsOwner: followingSet.has(entry.id), ownerFollowsViewer: followedBySet.has(entry.id) };
            const read = await readVisibleExplicitIntent(sc, entry.id, "public", nowMsIntent, edges);
            return { entry, read };
          }),
        );
        applyExplicitIntentWeighting(
          intentPool,
          viewerIntentRead.intents,
          new Map(reads.map(({ entry, read }) => [entry.id, read] as const)),
        );
      }

      // ── §35 / census-compass CP-02 ──────────────────────────────────────────
      // "Compass consumes its Passport projection variant; §35 does not rebuild
      // identity independently." Two things happen here, and both belong to the
      // person-card endpoint below rather than to this list:
      //
      //  1. `allowDiscoveryPersonCard` — the very gate
      //     GET /compass/people/:userId/passport applies, from the one module
      //     that owns it — decides whether this viewer may ask about this person
      //     AT ALL. A denial removes the person from the page ENTIRELY: not a
      //     redacted row, not a stub, not even an id on the wire. The gate is
      //     FAIL-CLOSED, so an unreadable opt-out table empties the page instead
      //     of filling it: "we could not check" and "you may" must never render
      //     alike, and a list is no exception to that.
      //
      //  2. `buildConsumerProjection(…, "discovery_card", …)` NAMES whoever
      //     survives. The identity columns this list used to read for itself
      //     (`username`, `display_name`, `name`, `avatar_url`,
      //     `show_profile_picture_publicly`) are gone from the candidate select
      //     above, so the Compass person CARD and the Compass person LIST now
      //     have exactly one source for who someone is — which is the whole of
      //     §35's canonical architecture rule.
      //
      // Preserve rank order and backfill denied candidates before slicing. Each
      // viewer check fans out to several queries, so bound both stages per page.
      const travGates = await mapLimit(intentPool, 4, (s) => allowDiscoveryPersonCard(sc, s.id));
      const topTravSlice = intentPool.filter((_, i) => travGates[i].allowed).slice(0, limit);

      const travCards = await mapLimit(topTravSlice, 4, (s) =>
        buildConsumerProjection(sc, "discovery_card", s.id, user.id, { nowMs }, "identityOnly")
          .catch((err: unknown) => {
            req.log.warn({ err, userId: s.id }, "compass traveler card projection failed");
            return null;
          }),
      );

      const travelerRecommendations = topTravSlice.flatMap((s, i) => {
        const card = travCards[i];
        // Fail-closed on the projection as well as on the gate: a person the
        // assembler cannot project at all, or projects only as the minimal
        // restricted (blocked / account-unavailable) card, is DROPPED. There is
        // no half-person shape for a list row to fall back to.
        if (!card || card.restricted) return [];
        const isPrivate = s.row.is_private ?? false;
        // A private account this viewer does not follow is a locked preview.
        // That wider suppression (handle, city, avatar, reason) is Compass's own
        // product rule, not Discovery's, and is deliberately NOT folded into the
        // shared projection — it narrows the projection, never widens it.
        const lockedPreview = isPrivate && !followingSet.has(s.id);
        // `identity.name` is already null unless the subject opted into
        // `show_real_name` — the assembler's fail-closed choke point owns that.
        // It is not blank-checked there, though (`presentedName` rejects a
        // whitespace-only name, `buildIdentity` does not), so a display_name of
        // "   " would render as a blank title. Falling through to the handle is
        // the answer every other surface gives.
        const projectedName =
          typeof card.identity.name === "string" && card.identity.name.trim().length > 0
            ? card.identity.name
            : null;
        const handle = card.identity.handle ?? null;
        const followStatus: "following" | "requested" | "not_following" =
          followingSet.has(s.id) ? "following"
          : requestedSet.has(s.id) ? "requested"
          : "not_following";
        return [{
          id:       s.id,
          type:     "traveler",
          category: "traveler",
          // Universal display-name rule: a name the viewer may not see falls
          // back to the handle (and to null for a locked preview, which
          // suppresses that too).
          title: projectedName ?? (lockedPreview ? null : handle),
          reason:   buildTravelerReasonText(
            s.reasonCode,
            isPrivate ? [] : s.sharedInterests,
            isPrivate ? null : (s.row.home_city ?? null),
            // A private profile suppresses its identifying detail here exactly
            // as it does for interests and city; the intent is theirs, not ours.
            isPrivate ? [] : s.sharedExplicitIntents,
          ),
          city:     isPrivate ? null : ((s.row.home_city ?? null) as string | null),
          data: {
            userId:          s.id,
            // Private profiles: suppress identifying details until followed
            username:        isPrivate ? null : handle,
            displayName:     projectedName,
            avatarUrl:       lockedPreview ? null : (card.identity.avatarUrl ?? null),
            homeCity:        isPrivate ? null : ((s.row.home_city ?? null) as string | null),
            isPrivate,
            verified:        card.identity.verified,
            sharedInterests: isPrivate ? [] : s.sharedInterests,
            // §8 — the explicit current-intent overlap that outranked it, and
            // the bounded weight it was worth, so "why this person" is
            // answerable from stored inputs rather than from the sentence.
            sharedExplicitIntents: isPrivate ? [] : s.sharedExplicitIntents,
            explicitIntentWeight:  s.intentBoost,
            reasonCode:      s.reasonCode,
            followStatus,
          },
        }];
      });

      void logCompassImpression(travelerRecommendations, user.id, effectiveSessionId);
      res.json({ recommendations: travelerRecommendations, surface, sessionId: effectiveSessionId });
      return;
    }

    // The ordinary recommendation surfaces use the same current decisions
    // as the feed. Keep Passport's existing empty answer for a withheld audience.
    const privacy = await feedPrivacy(sc, user.id);
    if (typeof privacy === "string") {
      if (surface === "map" && q?.trim()) sendError(res, "degraded_unavailable", "Could not answer this question. Please try again."); else res.json({ recommendations: [], surface });
      return;
    }
    if (!privacy) {
      sendError(res, "degraded_unavailable", "Could not verify recommendation settings.");
      return;
    }
    const profile = await profileForChoices(sc, user.id, privacy);
    // Allow caller to override the context city.
    // A chosen city is available only while its own setting is enabled.
    const unread = new Set<string>(), mayChooseCity = privacy.settings.use_chosen_city, home = mayChooseCity && (req.query as any).cityUnknown === "1" ? null : profile.currentCity, askedIn = (mayChooseCity && city) || home || null; // cityUnknown: the map shows a place whose city is not known, and that is not the home city
    const question = surface === "map" && q?.trim() ? await readQuestion(sc, q, { city: askedIn, mayChooseCity, tzOffsetMinutes: parseTzOffsetParam((req.query as any).tzOffsetMinutes), unread, viewer: { id: user.id, hidden: new Set([...profile.blockedUserIds, ...profile.blockerUserIds, ...profile.mutedUserIds]) } }) : null;
    const effectiveProfile = question ? { ...profile, currentCity: question.city } : city && mayChooseCity ? { ...profile, currentCity: city } : profile;
    const signals = defaultSignals(
      effectiveProfile as typeof profile, await localHourForRequest(sc, user.id, req),
    );
    const context = buildCompassContext(effectiveProfile as typeof profile, signals);
    // §13: thread the TemporaryIntent addend into ranking. This is a SEPARATE
    // input alongside the profile (Table 9's `+`), consumed by the scoring
    // engine's intent boost — never merged into or written back to the profile.
    // It runs inside scoreItem, AFTER the Safety/Eligibility/Privacy gates and
    // the k-anonymity aggregation, so it can only reorder what a user may
    // already see, never widen it.
    if (temporaryIntent) context.temporaryIntent = temporaryIntent;
    const items = (await hydrateCompassItems(sc, effectiveProfile, unread, privacy.settings.show_buddy_recommendations, question)).filter(item =>
      !privacy.suppressed.has(item.id) &&
      (privacy.settings.show_buddy_recommendations || item.type !== "buddy") &&
      (privacy.settings.show_people_recommendations || (item.type !== "user" && item.type !== "traveler"))
    );

    // Choose section and type whitelist by surface
    const sectionName: SectionName =
      surface === "search" ? "compass_picks" : "for_you";

    const answer = question && await answerOnMap(sc, question, items, effectiveProfile as typeof profile, context, unread, mayChooseCity);
    const { section: feedSection } = answer ? { section: answer } : await buildSection(
      sectionName, items,
      effectiveProfile as typeof profile,
      context,
      sc, null, {}, unread,
    );

    let candidateItems: any[] = feedSection?.items ?? [];
    // §17.2 (census-trips TR319): the trip surface consults the trip's priority switch.
    let tripAttention: AttentionReading | null = null;
    let attentionWithheld = 0;

    // ── Surface-specific post-filtering ──────────────────────────────────────

    if (surface === "trip") {
      // passesTripFilter: type whitelist + visibility + date-range (see CompassSurfaceFilters.ts)
      candidateItems = candidateItems.filter((fi: any) => passesTripFilter(fi, startDate, endDate));

      // Member-list signal: when tripId is supplied, fetch trip members and boost items
      // authored by or attended by a trip member (surface them first in the ranked list).
      if (tripId) {
        try {
          // census-compass CT-02: the trip's accepted member ids from Trips' projection
          // (somebody who left keeps a row and is no signal); unread is no signal.
          const members = privacy.settings.use_trip_data && await isLiveTripMember(sc, tripId, user.id) ? await buildTripCompassTripMemberIdsProjection(sc, tripId) : null;
          const memberSet = new Set<string>(
            members?.ok && acceptTripProjection(members.projection, {
              acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassTripMemberIdsProjection",
            }).accepted ? members.projection.acceptedMemberIds : [],
          );

          if (memberSet.size > 0) {
            // Partition: member-authored items first, then the rest (stable relative order)
            const memberItems = candidateItems.filter((fi: any) => {
              const inner = fi.item ?? fi;
              const authorId = inner.authorId ?? inner.data?.host_id ?? inner.data?.submitted_by;
              return authorId && memberSet.has(authorId);
            });
            const otherItems = candidateItems.filter((fi: any) => {
              const inner = fi.item ?? fi;
              const authorId = inner.authorId ?? inner.data?.host_id ?? inner.data?.submitted_by;
              return !(authorId && memberSet.has(authorId));
            });
            candidateItems = [...memberItems, ...otherItems];
          }
        } catch {
          // Non-fatal: member signal is best-effort; continue without it
        }

        // §17.2 (census-trips TR319): the trip's priority switch decides whether
        // commercial and entertainment items reach the brief at all. Safety and
        // logistics items stay; the static safety note below is appended after
        // this filter and is never withheld. A switch that cannot be read (the
        // operational-projections gate is closed on every deployment today)
        // withholds nothing and is reported as not consulted.
        tripAttention = await readTripAttention(sc, tripId, user.id);
        const held = applyAttentionSuppression(candidateItems, tripAttention, (fi: any) => {
          const inner = fi.item ?? fi;
          return [
            inner.type ?? fi.type, inner.category ?? fi.category, inner.data?.category, inner.data?.primary_category,
            ...(Array.isArray(inner.interestTags) ? inner.interestTags : []),
          ];
        });
        candidateItems = held.kept;
        attentionWithheld = held.withheld;
      }
    } else if (surface === "passport") {
      // Preserve the Passport-specific outgoing filter. The profile safety
      // check already considers both directions and mutes for all surfaces.
      const blockedIds = new Set(privacy.audience.blocks.outgoing);
      candidateItems = candidateItems.filter((fi: any) => passesPassportFilter(fi, blockedIds));
    }
    const missing = unreadOnSurface(surface, unread); if (saidNothingUnread(res, { sections: [{ items: candidateItems }] }, missing)) return; // only now: what was read may be of a kind that this surface does not show
    const topItems = candidateItems.slice(0, limit);

    // §14 "Matches current intent" — surfaced only when a live intent shaped
    // this ranking. The datum is the SAME `itemMatchesIntent` the scoring boost
    // is built on, so the line the map renders and the boost the ranker applied
    // can never disagree. Attached to `data` so the map's compassMapModel can
    // populate a CompassMapCandidate's matchesIntent/intentLabel from it.
    const intentLabel = temporaryIntent ? MAP_INTENT_LABELS[temporaryIntent.kind] : null;

    const recommendations = topItems.map((fi: any) => {
      const inner = fi.item ?? fi;
      const type  = String(inner.type ?? fi.type ?? "");
      const baseData = inner.data ?? null;
      const data = temporaryIntent
        ? {
            ...(baseData ?? {}),
            matchesIntent: itemMatchesIntent(inner as any, temporaryIntent),
            intentLabel,
          }
        : baseData;
      return {
        id:       String(inner.id ?? fi.id ?? ""),
        type,
        category: String(inner.category ?? fi.category ?? ""),
        title:    inner.title ?? fi.title ?? null,
        reason:   question ? whatItIs(inner) : buildReasonText(type, fi.explanationKey, effectiveProfile.currentCity ?? null),
        city:     inner.city ?? (inner.data?.city as string | undefined) ?? effectiveProfile.currentCity ?? null,
        data, ...(inner.feedback ? { feedback: inner.feedback } : {}),
      };
    });

    // ── Static trip-surface items: safety note + language tip ─────────────────
    // Appended after scored items, up to limit. Scope to trip surface only.
    if (surface === "trip") {
      const effectiveCity = effectiveProfile.currentCity ?? null;
      const remaining = limit - recommendations.length;

      if (remaining > 0 && effectiveCity) {
        recommendations.push({
          id:       `static_safety_tip_${effectiveCity.toLowerCase().replace(/\s+/g, "_")}`,
          type:     "safety_tip",
          category: "safety",
          title:    `Safety Note — ${effectiveCity}`,
          reason:   `Check current travel advisories and local emergency contacts for ${effectiveCity} before you go.`,
          city:     effectiveCity,
          data:     null,
        });
      }

      if (remaining > 1 && effectiveCity) {
        // Simple city → primary language lookup for common travel destinations
        const CITY_LANG: Record<string, string> = {
          "tokyo": "ja",     "osaka": "ja",     "kyoto": "ja",
          "paris": "fr",     "lyon": "fr",       "marseille": "fr",
          "berlin": "de",    "munich": "de",     "hamburg": "de",
          "madrid": "es",    "barcelona": "es",  "seville": "es",
          "rome": "it",      "milan": "it",      "naples": "it",
          "beijing": "zh",   "shanghai": "zh",   "guangzhou": "zh",
          "seoul": "ko",     "busan": "ko",
          "moscow": "ru",    "saint petersburg": "ru",
          "istanbul": "tr",  "ankara": "tr",
          "bangkok": "th",   "chiang mai": "th", "phuket": "th",
          "jakarta": "id",   "bali": "id",       "surabaya": "id",
          "ho chi minh city": "vi", "hanoi": "vi",
          "mumbai": "hi",    "delhi": "hi",      "jaipur": "hi",
          "cairo": "ar",     "dubai": "ar",      "abu dhabi": "ar", "riyadh": "ar",
          "amsterdam": "nl", "rotterdam": "nl",
          "warsaw": "pl",    "krakow": "pl",
          "lisbon": "pt",    "porto": "pt",     "sao paulo": "pt", "rio de janeiro": "pt",
          "athens": "el",    "stockholm": "sv",
          "manila": "fil",   "cebu": "fil",
        };
        const LANG_NAMES: Record<string, string> = {
          ja: "Japanese", fr: "French", de: "German", es: "Spanish",
          it: "Italian", zh: "Chinese (Mandarin)", ko: "Korean",
          ru: "Russian", tr: "Turkish", th: "Thai", id: "Indonesian",
          vi: "Vietnamese", hi: "Hindi", ar: "Arabic", nl: "Dutch",
          pl: "Polish", pt: "Portuguese", el: "Greek", sv: "Swedish",
          fil: "Filipino (Tagalog)",
        };
        const destLang = CITY_LANG[effectiveCity.toLowerCase()] ?? null;
        // `preferredLanguages` — the field CompassProfileService actually
        // returns (CompassProfileService.ts:237). This read was
        // `(profile as any).preferred_languages`, so it was always undefined:
        // `userLangs` was always EMPTY, which made `isEnglishUser` always true
        // and made `!userLangs.has(destLang)` always true. The language-barrier
        // nudge therefore ignored the user's actual languages completely.
        const userLangs = new Set(
          (profile.spokenLanguages ?? profile.preferredLanguages ?? []).map((l: string) => l.toLowerCase().split("-")[0]),
        );
        const isEnglishUser = userLangs.size === 0 || userLangs.has("en");
        const isDestEnglish = !destLang || destLang === "en";

        if (destLang && LANG_NAMES[destLang] && !userLangs.has(destLang) && !(isEnglishUser && isDestEnglish)) {
          const langName = LANG_NAMES[destLang];
          recommendations.push({
            id:       `static_language_tip_${effectiveCity.toLowerCase().replace(/\s+/g, "_")}`,
            type:     "language_tip",
            category: "language",
            title:    `${langName} Spoken Here`,
            reason:   `${effectiveCity} is primarily ${langName}-speaking. A few phrases like "hello" and "thank you" go a long way!`,
            city:     effectiveCity,
            data:     null,
          });
        }
      }
    }

    // Revalidate the selected sources in one batch per kind before any
    // exposure is recorded. Static trip tips have no backing source row.
    if (topItems.length && !await currentCompassSources(sc, user.id, { sections: [{ items: topItems }], withWhatIsOn: answer !== null }, [], new Set(), safetyAttentionFrom(profile.safeReturnActive))) {
      sendError(res, "degraded_unavailable", "Suggested items changed. Please try again.");
      return;
    }
    if (!await stillAuthorized(sc, user.id, privacy.revision, res,
      surface === "passport" ? () => res.json({ recommendations: [], surface }) : undefined)) return;

    void logCompassImpression(recommendations, user.id, effectiveSessionId);
    res.json({
      recommendations, surface, sessionId: effectiveSessionId, ...unreadSources(missing), ...(answer ? { question: answer.question } : {}),
      ...(tripAttention ? { attention: attentionOnTheWire(tripAttention, attentionWithheld) } : {}),
    });
  } catch (err) {
    req.log.error({ err }, "compass/recommendations: build failed"); if (surface === "map" && q?.trim()) { sendError(res, "degraded_unavailable", "Could not answer this question. Please try again."); return; } // an empty list would say that there is nothing
    res.json({ recommendations: [], surface });
  }
});

// ── POST /api/compass/create-suggestions ─────────────────────────────────────
// Returns up to 3 category/vibe suggestions for an event being created, derived
// from keyword matching against the draft title.
// Used by the Create Event screen to show dismissible category chip hints.
//
// Body: { type: "event", titleDraft: string }
// Response: { suggestions: Array<{ category: string; vibe: string; reason: string }> }

const createSuggestionsSchema = z.object({
  type:       z.literal("event"),
  titleDraft: z.string().min(1).max(400),
});

// Keyword → category map (longest match wins; keywords are substrings lowercased)
const CATEGORY_KEYWORDS: Array<{ category: string; vibe: string; keywords: string[]; reason: string }> = [
  { category: "Hiking",        vibe: "adventure",   keywords: ["hike", "hik", "trail", "trek", "mountain", "climb", "summit", "waterfall"],        reason: "Outdoor adventure vibes from your title" },
  { category: "Beach & Water", vibe: "chill",       keywords: ["beach", "surf", "swim", "ocean", "sea", "island", "snorkel", "dive", "boat"],      reason: "Beach or water activity detected" },
  { category: "Food & Drinks", vibe: "social",      keywords: ["food", "eat", "dinner", "lunch", "brunch", "breakfast", "restaurant", "cafe", "coffee", "cook", "taste", "wine", "beer", "bbq", "grill", "feast"], reason: "Food or drink event vibe" },
  { category: "Nightlife",     vibe: "party",       keywords: ["night", "party", "club", "dance", "dj", "rave", "bar hop", "pub", "drinks", "karaoke", "fiesta"], reason: "Nightlife energy in your title" },
  { category: "Music",         vibe: "culture",     keywords: ["music", "concert", "band", "live", "show", "festival", "gig", "acoustic", "jam", "sing"], reason: "Music or performance theme" },
  { category: "Culture",       vibe: "explore",     keywords: ["museum", "art", "gallery", "culture", "history", "heritage", "temple", "church", "tour", "exhibit", "craft"], reason: "Cultural experience theme" },
  { category: "Sports",        vibe: "active",      keywords: ["sport", "game", "match", "football", "basketball", "volleyball", "run", "marathon", "cycling", "bike", "yoga", "fitness", "workout", "gym", "tennis", "badminton"], reason: "Active or sports theme" },
  { category: "Photography",   vibe: "creative",    keywords: ["photo", "photoshoot", "shoot", "sunset", "sunrise", "lightroom", "golden hour", "portrait"], reason: "Photography or visual art" },
  { category: "Adventure",     vibe: "thrill",      keywords: ["adventure", "extreme", "skydiv", "paraglid", "zipline", "rappel", "abseil", "caving", "bungee"], reason: "Thrill-seeking adventure" },
  { category: "Wellness",      vibe: "relaxed",     keywords: ["yoga", "meditat", "spa", "wellness", "retreat", "mindful", "breathwork", "detox", "pilates"], reason: "Wellness or self-care theme" },
  { category: "Social",        vibe: "community",   keywords: ["meetup", "network", "socializ", "hangout", "chill", "mingle", "connect", "community", "expat", "traveler meetup", "language exchange"], reason: "Social gathering vibe" },
  { category: "Shopping",      vibe: "explore",     keywords: ["shop", "market", "bazaar", "flea", "vintage", "thrift", "swap", "mall"],            reason: "Shopping or market visit" },
  { category: "Nature",        vibe: "chill",       keywords: ["nature", "forest", "garden", "park", "wildlife", "bird", "picnic", "scenic", "botanical"], reason: "Nature outing detected" },
];

function inferEventCategories(titleDraft: string): Array<{ category: string; vibe: string; reason: string }> {
  const lower = titleDraft.toLowerCase();
  const matched: Array<{ category: string; vibe: string; reason: string; score: number }> = [];

  for (const entry of CATEGORY_KEYWORDS) {
    let score = 0;
    for (const kw of entry.keywords) {
      if (lower.includes(kw)) score += kw.length; // longer matches score higher
    }
    if (score > 0) matched.push({ category: entry.category, vibe: entry.vibe, reason: entry.reason, score });
  }

  matched.sort((a, b) => b.score - a.score);
  return matched.slice(0, 3).map(({ category, vibe, reason }) => ({ category, vibe, reason }));
}

router.post("/compass/create-suggestions", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const parsed = createSuggestionsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const { titleDraft } = parsed.data;
  const suggestions = inferEventCategories(titleDraft);

  res.json({ suggestions, type: "event" });
});

// ── Buddy reason text ─────────────────────────────────────────────────────────
function buildBuddyReasonText(
  reasonCode: string,
  city: string | null,
  buddyData: Record<string, unknown>,
): string {
  if (reasonCode === "available_today") return city ? `Available today in ${city}` : "Available today";
  if (reasonCode === "available_this_week") return city ? `Available this week in ${city}` : "Available this week";
  if (reasonCode === "city_match" && city) return `Based in ${city}`;
  if (reasonCode.startsWith("category_")) {
    const cat = reasonCode.replace("category_", "");
    const CAT_LABELS: Record<string, string> = {
      nightlife: "nightlife", city: "city exploring", language: "language support",
      shopping: "shopping", arrival: "airport arrival", content: "content creation",
      adventure: "group adventures", food: "food & dining", nature: "nature trips",
      culture: "cultural tours", wellness: "wellness", other: "local experiences",
    };
    return `Verified buddy for ${CAT_LABELS[cat] ?? cat}`;
  }
  if (reasonCode === "language_match") {
    const langs = (buddyData.languages as string[] | undefined) ?? [];
    return langs.length > 0 ? `Speaks ${langs.slice(0, 2).join(" & ")}` : "Language match";
  }
  return "Verified buddy";
}

// ── Traveler reason text ──────────────────────────────────────────────────────
/** The minimum shape `applyExplicitIntentWeighting` mutates. */
export interface ExplicitIntentWeightable {
  id: string;
  score: number;
  reasonCode: string;
  sharedExplicitIntents: string[];
  intentBoost: number;
}

/** What one traveler's visible explicit-intent read yields. */
export interface ExplicitIntentReadLike {
  intents: string[];
  hasActiveWindow: boolean;
}

/**
 * Passport `:94` / §8 — weight EXPLICIT CURRENT INTENT above generic interests,
 * in place, and re-sort.
 *
 * Pure and separate from the route so the rule can be proven rather than
 * inferred from an integration fixture. Three properties it must have, and
 * each is a test:
 *
 *   1. A traveler with NO active open-to-plans window gets no boost, whatever
 *      their intent list says. `explicitIntentBoost` enforces this; the loop
 *      must not work around it.
 *   2. One shared explicit intent outweighs one shared generic interest,
 *      because INTENT_WEIGHT_PER_MATCH (12) > GENERIC_WEIGHT_PER_MATCH (4) and
 *      the list's generic term is now `genericInterestWeight` too.
 *   3. A boosted traveler's REASON changes to `explicit_intent`, so the list
 *      says which of the two signals put them there.
 *
 * A traveler whose boost is zero is left completely untouched — same score,
 * same reason code, same (empty) overlap — so ordering changes ONLY where an
 * explicit window exists on both sides.
 */
export function applyExplicitIntentWeighting<T extends ExplicitIntentWeightable>(
  entries: T[],
  viewerIntents: readonly string[],
  readByTravelerId: ReadonlyMap<string, ExplicitIntentReadLike>,
): T[] {
  if (viewerIntents.length === 0) return entries;
  for (const entry of entries) {
    const read = readByTravelerId.get(entry.id);
    if (!read) continue;
    const shared = sharedItems([...viewerIntents], read.intents);
    const boost  = explicitIntentBoost(shared.length, read.hasActiveWindow);
    if (boost <= 0) continue;
    entry.sharedExplicitIntents = shared.slice(0, 3);
    entry.intentBoost = boost;
    entry.score += boost;
    entry.reasonCode = "explicit_intent";
  }
  entries.sort((a, b) => b.score - a.score);
  return entries;
}

export function buildTravelerReasonText(
  reasonCode: string,
  sharedInterests: string[],
  city: string | null,
  /** §8 explicit current intents shared with the viewer, when that is the reason. */
  sharedExplicitIntents: string[] = [],
): string {
  // Passport `:94` — an explicit CURRENT intent is a different and stronger
  // statement than a long-term interest, and it is named first so the traveller
  // can see which of the two put this person in front of them.
  if (reasonCode === "explicit_intent" && sharedExplicitIntents.length > 0) {
    return `Open to plans right now: ${sharedExplicitIntents.slice(0, 2).join(", ")}`;
  }
  if (reasonCode === "mutual_connections") return "People you both follow";
  if (reasonCode === "destination_overlap") return "Heading to the same destination";
  if (reasonCode === "shared_interests" && sharedInterests.length > 0) {
    return `Shared interests: ${sharedInterests.slice(0, 2).join(", ")}`;
  }
  if (reasonCode === "city_overlap" && city) return `Also travels to ${city}`;
  if (reasonCode === "language_match") return "Language match";
  return "Similar travel style";
}

// ── Reason text helper ────────────────────────────────────────────────────────
function buildReasonText(type: string, explanationKey: string | undefined, city: string | null): string {
  if (explanationKey) {
    if (type === "event") return "Upcoming event matching your interests";
    if (type === "hidden_gem") return "Hidden gem near your destination"; if (type === "place") return "Place near your destination";
    if (type === "user" || type === "traveler") return "Traveler you may want to follow";
  }
  if (city) return `Top pick in ${city}`;
  return "Recommended for you";
}

// ── GET /api/compass/debug/recommendations ────────────────────────────────────
// Admin-only debug view of recent served recommendations.
// Returns the last 100 rows from compass_served_recommendations for a user,
// or across all users if no userId query param is provided.

router.get("/compass/debug/recommendations", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  // Admin gate: must have profiles.role = 'admin'
  // and an active account. The shared predicate reads both together
  // (lib/requireAdmin.ts): a deleted, deactivated or pending-deletion
  // administrator is refused, and so is one whose account cannot be read.
  // It sends nothing itself, so the refusal below is this route's own.
  // Nothing is remembered: both are read for every request.

  if (!(await isAdmin(client, user.id))) {
    res.status(403).json({ error: "forbidden", message: "Admin role required" });
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  const targetUserId = typeof req.query.userId === "string" ? req.query.userId : null;
  const limit        = Math.min(Number(req.query.limit ?? 100), 200);

  let query = sc
    .from("compass_served_recommendations")
    .select("recommendation_id, user_id, item_id, item_type, section_name, explanation_key, created_at, explanation_looked_up_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (targetUserId) {
    query = query.eq("user_id", targetUserId);
  }

  const { data, error } = await query;

  if (error) {
    req.log.warn({ err: error }, "compass/debug/recommendations: read failed");
    sendError(res, "db_error", "Could not load recommendations", { exposeDetail: true });
    return;
  }

  res.json({
    recommendations: data ?? [],
    count:           (data ?? []).length,
    filter_user_id:  targetUserId,
  });
});

// ── GET /api/compass/telegraph ─────────────────────────────────────────────
// Returns up to 4 Compass recommendation cards relevant to a chat thread.
// Used by the Ask Compass chip in the Telegraph compose bar.
//
// Query params:
//   threadId — the message thread UUID (required)
//
// Auth required.
// Feature-flag gated: compass_telegraph (COMPASS_TELEGRAPH flag).
// Rate-limited: 5 requests per minute per user.
//
// Privacy rules:
//   - Only returns content accessible to ALL thread participants.
//   - Private/invite-only items are excluded.
//   - Blocked user content is excluded.
//   - The caller must be an active member of the thread.

const TELEGRAPH_SURFACE_TYPES = new Set(["event", "place", "hidden_gem", "activity"]);
const TELEGRAPH_RATE_LIMIT    = 5;
const TELEGRAPH_WINDOW_MS     = 60_000; // 1 minute

const telegraphQuerySchema = z.object({
  threadId: z.string().uuid({ message: "threadId must be a valid UUID" }),
});

router.get("/compass/telegraph", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  // Feature flag gate
  const telegraphEnabled = await isEnabled(sc, "COMPASS_TELEGRAPH").catch(() => false);
  if (!telegraphEnabled) {
    sendError(res, "feature_disabled", "compass_telegraph feature is not enabled");
    return;
  }

  // Rate limit: 5 requests per minute per user
  const rl = checkRateLimit("compass_telegraph", user.id, TELEGRAPH_RATE_LIMIT, TELEGRAPH_WINDOW_MS);
  if (!rl.allowed) {
    res.status(429).json({
      error:        "rate_limited",
      message:      "Too many Compass requests — please wait a moment.",
      retryAfterMs: rl.retryAfterMs,
    });
    return;
  }

  // Validate threadId
  const parsed = telegraphQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid threadId");
    return;
  }
  const { threadId } = parsed.data;

  // Verify caller is an active member of the thread
  const { data: membership, error: membershipErr } = await withoutBlockedSeats(sc, { threadId, userId: user.id }, sc
    .from("message_thread_members")
    .select("user_id")
    .eq("thread_id", threadId)
    .eq("user_id", user.id)
    .is("left_at", null)
    .maybeSingle());
  if (membershipErr) { sendError(res, "degraded_unavailable", "We could not check this conversation right now. Please try again shortly."); return; }
  if (!membership) {
    sendError(res, "forbidden", "Not a member of this thread");
    return;
  }

  try {
    // Load all active thread participants
    const { data: memberRows } = await sc
      .from("message_thread_members")
      .select("user_id")
      .eq("thread_id", threadId)
      .is("left_at", null);

    const participantIds: string[] = (memberRows as any[] ?? []).map((r: any) => r.user_id as string);

    // Resolve city context:
    // 1. Trip city (if this is a trip thread)
    // 2. Participants' home cities
    let cityContext: string | null = null;
    let tripId: string | null = null;

    const { data: threadRow } = await sc
      .from("message_threads")
      .select("thread_type, trip_id")
      .eq("id", threadId)
      .maybeSingle();

    tripId = (threadRow as any)?.trip_id ?? null;

    if (tripId) {
      // census-compass CT-02: the trip's destination from Trips' typed trip projection;
      // unread or refused is no trip city, as the unbound raw read was.
      const tripRead = await buildTripCompassTripSummaryProjection(sc, tripId);
      cityContext = tripRead.ok && acceptTripProjection(tripRead.projection, {
        acceptedSchemaVersion: TRIP_PROJECTION_SCHEMA_VERSION, metric: "TripCompassTripSummaryProjection",
      }).accepted ? tripRead.projection.trip?.destinationCity ?? null : null;
    }

    // Fallback: use viewer's Compass profile city, or participants' cities
    if (!cityContext) {
      const profile = await getCompassProfile(sc, user.id).catch(() => null);
      cityContext = profile?.currentCity ?? null;
    }

    if (!cityContext && participantIds.length > 0) { const townsKnown = await readBlockExclusions(sc, user.id, { among: participantIds.filter((id) => id !== user.id) });
      const { data: profileRows } = await sc
        .from("profiles")
        .select("home_city")
        .in("id", townsKnown.ok ? participantIds.filter((id) => id !== user.id && !isExcluded(townsKnown, id)) : []).eq("is_private", false).eq("account_status", "active"); // the town of a private account, or across a block, is nobody's context
      const cities = ((profileRows as any[]) ?? [])
        .map((r: any) => r.home_city as string | null)
        .filter(Boolean);
      cityContext = cities[0] ?? null;
    }

    // Load caller's Compass profile for scoring/filtering
    const { profile: viewerProfile, safeReturn } = await profileWithSafeReturn(sc, user.id).catch(() => ({ profile: null, safeReturn: null }));
    const effectiveProfile = viewerProfile
      ? (cityContext ? { ...viewerProfile, currentCity: cityContext } : viewerProfile)
      : null;

    if (!effectiveProfile || !safeReturn) {
      // Return empty gracefully when profile is unavailable
      res.json({ cards: [], city: cityContext });
      return;
    }

    // Hydrate compass items (uses city context from the profile)
    const rawItems = offeredNow(safeReturn, await hydrateCompassItems(sc, effectiveProfile), (item) => item).rows;

    // Filter to telegraph-eligible types and public-only.
    // Deny-by-default: items without an explicit visibility === "public" are
    // excluded so missing metadata never inadvertently surfaces private content.
    const eligible = rawItems.filter((item) => {
      if (!TELEGRAPH_SURFACE_TYPES.has(item.type)) return false;
      const vis = (item as any).data?.visibility ?? (item as any).visibility;
      if (vis !== "public") return false;
      return true;
    });

    // Score and rank via the pipeline
    const signals = defaultSignals(effectiveProfile, await localHourForRequest(sc, user.id, req));
    const context = buildCompassContext(effectiveProfile, signals);

    // Build section to get scored, ranked items
    const { section: feedSection } = await buildSection(
      "for_you",
      eligible,
      effectiveProfile,
      context,
      sc,
    );

    // Take up to 4 cards, projecting to a safe public shape
    const cards = (feedSection?.items ?? []).slice(0, 4).map((fi: any) => {
      const inner = fi.item ?? fi;
      return {
        id:          String(inner.id ?? fi.id ?? ""),
        type:        String(inner.type ?? fi.type ?? ""),
        title:       inner.title ?? fi.title ?? null,
        city:        inner.city ?? inner.data?.city ?? cityContext ?? null,
        category:    inner.category ?? inner.data?.category ?? null,
        description: inner.description ?? inner.data?.description ?? inner.blurb ?? inner.data?.blurb ?? null,
        // `data.headerImageUrl` is the key CompassItemHydrator actually writes
        // (lines 254 and 308). Without it this chain never matched anything the
        // hydrator produced, so telegraph cards were always imageless.
        imageUrl:    inner.imageUrl ?? inner.image_url
                       ?? inner.data?.headerImageUrl ?? inner.data?.imageUrl ?? null,
        // Include public-safe subset of data — no private/exact-location fields
        data: (() => {
          const d: Record<string, unknown> = {};
          const src = inner.data ?? {};
          for (const key of ["title", "city", "category", "type", "startsAt", "rating", "neighborhood", "venueType"]) {
            if (src[key] !== undefined) d[key] = src[key];
          }
          return Object.keys(d).length > 0 ? d : undefined;
        })(),
      };
    });

    req.log?.info({ userId: user.id, threadId, cardCount: cards.length, city: cityContext }, "compass/telegraph: served");
    res.json({ cards, city: cityContext });
  } catch (err) {
    req.log?.error({ err }, "compass/telegraph: build failed");
    // Always fail open — return empty cards rather than an error
    res.json({ cards: [], city: null });
  }
});

// ── GET /api/compass/people/:userId/passport ──────────────────────────────────
//
// §21 TABLE 22, Compass row: "permitted identity, availability, intent, trust
// capabilities, Trip/shared context". §8 pairs Compass person cards with
// Discovery ones and the discovery_card variant serves both — it carries the
// trust CAPABILITIES (`capabilities.owner`) Compass eligibility reads, and its
// `intent` is the EXPLICIT current intent from the §8 availability-window
// domain, which is precisely the signal §8 tells Compass to weight above
// generic interests (`explicitIntentBoost` / `genericInterestWeight`, exported
// from the same module so the weighting and the card read one truth).
//
// §35's loop — "Compass combines the two permitted Passport projections with
// live Map intelligence" — is two calls to this, one per traveler, not a
// Compass-local reconstruction of who those travelers are.
router.get("/compass/people/:userId/passport", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { userId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    sendError(res, "invalid_payload", "Invalid user id");
    return;
  }

  const rl = checkRateLimit("compass_person_card", user.id, 60, 60_000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", Math.ceil(rl.retryAfterMs / 1000).toString());
    sendError(res, "rate_limited", "Too many requests. Please wait.");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not available"); return; }

  // Same gate as the Discovery card, from the same module: a traveler the
  // people-recommendation list must not surface is not reachable by id either.
  const gate = await allowDiscoveryPersonCard(sc, userId);
  if (!gate.allowed) { sendError(res, "not_found", "User not found"); return; }

  try {
    const passport = await buildConsumerProjection(sc, "discovery_card", userId, user.id);
    if (!passport) { sendError(res, "not_found", "User not found"); return; }
    res.status(200).json({ passport });
  } catch (err) {
    req.log.warn({ err, userId }, "compass person card projection failed");
    sendError(res, "db_error", "Could not load person card");
  }
});

// The client opens one served community place. The feed snapshot is not a
// permission grant, and a place name or description never needs to enter a URL.
router.get("/compass/places/:id", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const auth = await requireUser(req, res, "current");
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) { sendError(res, "invalid_payload"); return; }
  const id = parsed.data.toLowerCase();
  const userId = auth.user.id;
  try {
    if (!await isCompassEnabled(sc) || !await isEnabled(sc, "COMPASS_FEED_ENABLED")) {
      sendError(res, "feature_disabled"); return;
    }
    const privacy = await feedPrivacy(sc, userId);
    if (!privacy || typeof privacy === "string") {
      sendError(res, "degraded_unavailable"); return;
    }
    if ([id, "place:" + id, "db/" + id].some(key => privacy.ignored.has(key) || privacy.suppressed.has(key))) {
      sendError(res, "not_found"); return;
    }
    const {blocks, mutes} = privacy.audience;
    const excluded = new Set([...blocks.outgoing, ...blocks.incoming, ...mutes.ids]);
    const { readCompassPlace } = await import("./discovery.js");
    const place = await readCompassPlace(userId, id, excluded);
    if (place === undefined) { sendError(res, "degraded_unavailable"); return; }
    if (!place) { sendError(res, "not_found"); return; }
    if (!await stillAuthorized(sc, userId, privacy.revision, res)) return;
    res.json({place});
  } catch {
    sendError(res, "degraded_unavailable");
  }
});

export default router;

import { DEFAULT_CHOICES, parseCompassChoices } from "../lib/compassChoices.js";
import { keepRecommendations } from "../lib/recommendationChoices.js";

type CurrentPrivacy = Exclude<Awaited<ReturnType<typeof feedPrivacy>>, string | null>;

// A manual selection can coexist with an older GPS city. Clearing it must
// not turn the old city into a new selection. Keep the unfiltered profile
// cache separate from these decisions, including on the tier-zero read.
async function profileWithCity(sc: SupabaseClient, userId: string, privacy: CurrentPrivacy, fresh = false) {
  const base = await getCompassProfile(sc, userId, fresh, privacy.audience);
  const row = privacy.audience.location.data;
  const { use_location, use_chosen_city } = privacy.settings;
  const noCity = { ...base, currentCity: null, currentCountry: null };
  if (!row) return noCity;
  const manual = typeof row.manual_city === "string" ? row.manual_city.trim() : "";
  if (manual || row.source === "manual_city") {
    return manual && use_chosen_city
      ? { ...base, currentCity: manual, currentCountry: row.manual_country ?? null }
      : noCity;
  }
  if (["gps", "gps_fresh", "gps_cached", "last_known"].includes(row.source)) {
    return use_location && row.permission_status === "granted" ? base : noCity;
  }
  // A legacy city with no provenance needs both choices. Never reuse
  // an unclassified city after one choice or device permission was withdrawn.
  return !row.source && use_location && use_chosen_city &&
    (row.permission_status == null || row.permission_status === "granted") ? base : noCity;
}

// Use the same decisions for context and cold or cached recommendations.
async function profileForChoices(sc: SupabaseClient, userId: string, privacy: CurrentPrivacy) {
  const base = await profileWithCity(sc, userId, privacy);
  const { settings } = privacy;
  return {
    ...base,
    ...(!settings.use_trip_data ? { hasActiveTrip: false, hasActiveBooking: false,
      upcomingTripWithin48h: false, hasFutureTripScheduled: false } : {}),
    ...(!settings.use_history ? { categoryWeights: null } : {}),
  };
}

/**
 * The people of the travellers' list, each with what may rank and explain them to this reader.
 *
 * A private account or Passport gives its city, languages and interests to its friends; a follow is not that person's yes
 * (lib/profileVisibility.ts). Towards everybody else it is `reserved`: ranked without these, without its trips and its open
 * plans, and named without a reason of its own. A friendship that cannot be read is none.
 */
async function travellersAsTold(sc: any, readerId: string, people: any[]): Promise<{ people: any[]; reserved: ReadonlySet<string> }> {
  const closed = people.filter((p) => p.is_private || p.passport_visibility === "private").map((p) => p.id as string);
  if (closed.length === 0) return { people, reserved: new Set() };
  const [one, other] = await Promise.all([
    sc.from("user_friendships").select("user_b").eq("user_a", readerId).in("user_b", closed),
    sc.from("user_friendships").select("user_a").eq("user_b", readerId).in("user_a", closed),
  ]);
  const friends = new Set<string>([...(one.data ?? []).map((r: any) => r.user_b), ...(other.data ?? []).map((r: any) => r.user_a)]);
  const reserved = new Set(closed.filter((id) => !friends.has(id)));
  return { people: people.map((p) => (reserved.has(p.id) ? { ...p, home_city: null, spoken_languages: [], interests: [] } : p)), reserved };
}

/**
 * `?check=` on a section: which of the cards on the screen may stay. The phone asks this every few seconds, so it writes
 * no receipt and touches no cache (compass/CompassCardRecheck.ts).
 */
async function answerCardRecheck(
  sc: SupabaseClient, userId: string, privacy: CurrentPrivacy, flags: Record<string, boolean>, section: string, asked: unknown, res: Response,
) {
  const cards = askedCards(asked);
  if (!cards) { sendError(res, "invalid_payload", "Unknown cards"); return; }
  const { settings, audience: { blocks, mutes, preferences }, ignored, suppressed } = privacy;
  const still = await cardsStillShown(sc, {
    id: userId,
    excluded: new Set([...blocks.outgoing, ...blocks.incoming, ...mutes.ids]),
    hidden: new Set([...ignored, ...suppressed]),
    off: new Set(settings.show_buddy_recommendations === false ? ["buddy"] : []),
    choices: parseCompassChoices(preferences.data), flags,
  }, cards);
  if (!still) { sendError(res, "degraded_unavailable", "Could not check these recommendations."); return; }
  res.json({ section, still });
}
import { askedCards, cardsStillShown } from "../compass/CompassCardRecheck.js"; import { offeredNow, readSafetyAttention, safetyAttentionFrom, withSafeReturn } from "../compass/CompassSafetyAttention.js"; import { offersThatHold } from "../compass/CompassItemStanding.js";

/** The kept profile with the Safe Return state of now: a session that started or ended by way of another server does not renew it. */
async function profileWithSafeReturn(sc: SupabaseClient, userId: string) {
  const [kept, safeReturn] = await Promise.all([getCompassProfile(sc, userId), readSafetyAttention(sc, userId)]);
  return { profile: withSafeReturn(kept, safeReturn), safeReturn };
}

/** Answers with an error, and says so, when a page is empty and something could not be read: that is not "there is nothing". */
function saidNothingUnread(res: Response, page: { sections: ReadonlyArray<{ items: readonly unknown[] }> }, unread: ReadonlySet<string>): boolean {
  if (unread.size === 0 || page.sections.some((section) => section.items.length > 0)) return false;
  sendError(res, "degraded_unavailable", "Could not read these recommendations. Please try again.");
  return true;
}

/** What a page that does have items lacks because it could not be read. */
const unreadSources = (unread: ReadonlySet<string>) => (unread.size > 0 ? { unreadSources: [...unread].sort() } : {});

// ── The one answer to a suggestion ───────────────────────────────────────────

/** `confirming`: the plan is being written. Older answers name `confirmed` or `declined` only. */
type ProposalOutcome = { status?: "confirming" | "confirmed" | "declined"; itemId?: string | null };
/** After this time a confirmation that has not finished is taken for one that was cut off. */
const CONFIRMING_MS = 60_000;

/** The id of the message that holds the answer to this suggestion. The table takes an id once, so one answer is stored. */
function answerId(conversationId: string, proposalId: string): string {
  const h = createHash("sha256").update(`${conversationId}:${proposalId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Stores this answer, unless there is one: then that one is given back. Two devices can confirm and decline at the same
 * moment, and the one that comes second is told what the first has said. With `declined` a confirmation that was cut off
 * before the plan was written is replaced (`asked` says where to look for the plan).
 */
async function claimProposal(sc: SupabaseClient, conversationId: string, proposalId: string, content: string, outcome: ProposalOutcome, asked?: { proposal: AddToTripProposal; userId: string } | null): Promise<"mine" | "unread" | ProposalOutcome> {
  const id = answerId(conversationId, proposalId), payload = { resolvedProposals: [proposalId], proposalOutcome: { proposalId, ...outcome } };
  const { error } = await sc.from("compass_conversation_messages").insert({ id, conversation_id: conversationId, role: "assistant", content, payload, prompt_version: COMPASS_ASK_PROMPT_VERSION });
  if (!error) return "mine";
  if (error.code !== "23505") return "unread";
  const { data, error: unread } = await sc.from("compass_conversation_messages").select("payload, created_at").eq("id", id).maybeSingle();
  if (unread || !data) return "unread";
  const first = ((data as any).payload?.proposalOutcome ?? {}) as ProposalOutcome;
  if (outcome.status !== "declined" || first.status !== "confirming" || !asked || Date.now() - Date.parse(String((data as any).created_at)) < CONFIRMING_MS) return first;
  const { data: item, error: itemUnread } = await ownItemId(sc, sourceOf(asked.proposal), asked.userId);
  if (itemUnread) return "unread";
  if (item) return { status: "confirmed" };
  const { data: replaced, error: failed } = await sc.from("compass_conversation_messages").update({ content, payload }).eq("id", id).eq("payload->proposalOutcome->>status", "confirming").select("id").maybeSingle();
  return failed ? "unread" : replaced ? "mine" : first;
}

/** The plan was refused, so the suggestion is open again. Only the request that stored the answer takes it back. */
async function giveUpClaim(sc: SupabaseClient, claim: "mine" | ProposalOutcome, conversationId: string, proposalId: string): Promise<void> {
  if (claim === "mine") await sc.from("compass_conversation_messages").delete().eq("id", answerId(conversationId, proposalId)).eq("payload->proposalOutcome->>status", "confirming");
}

/**
 * The plan is written, and the answer is stored where this suggestion is still being confirmed. True: it took so long that
 * it was taken for cut off, and was declined. The person was told that it is not added, so that stands.
 */
async function declinedMeanwhile(sc: SupabaseClient, conversationId: string, proposalId: string, answer: { content: string; payload: Record<string, unknown> }): Promise<boolean> {
  const row = () => sc.from("compass_conversation_messages"), id = answerId(conversationId, proposalId);
  const { data: mine, error } = await row().update(answer).eq("id", id).eq("payload->proposalOutcome->>status", "confirming").select("id").maybeSingle();
  if (mine || error) return false;
  return (((await row().select("payload").eq("id", id).maybeSingle()).data as any)?.payload?.proposalOutcome?.status) === "declined";
}
/** Takes the plan that this confirmation has just written off the trip again. False: it is still there. */
async function takenBack(kernel: any, proposal: AddToTripProposal, userId: string, itemId: string): Promise<boolean> {
  return (await executeTripCommand(kernel, { commandId: randomUUID(), tripId: proposal.tripId, actorUserId: userId, idempotencyKey: `compass:declined:${itemId}`, type: "REMOVE_PLAN", payload: { item_id: itemId, removed_at: new Date().toISOString() } })).ok;
}

/** What the plan item of this suggestion says about where it comes from. */
const sourceOf = (proposal: AddToTripProposal) => ({ tripId: proposal.tripId, type: proposal.placeId ? "place" : "compass", id: proposal.placeId ?? proposal.proposalId });
/** The plan item of this person's suggestion, or the one with this id; null when it is off the plan or not theirs to see. */
const addedItem = (sc: SupabaseClient, userId: string, proposal: AddToTripProposal, id?: string | null) => itemForItsAdder(sc, sourceOf(proposal), userId, id);
/** Somebody else added the same place at the same moment, and this person may see it. */
async function inThePlanAlready(sc: SupabaseClient, code: string | undefined, userId: string, proposal: AddToTripProposal): Promise<boolean> {
  return !!proposal.placeId && await addedMeanwhile(sc, code, proposal.tripId, userId, "place", proposal.placeId) !== null;
}
import { itemForItsAdder, ownItemId } from "../server/trips/decisionReads.js";

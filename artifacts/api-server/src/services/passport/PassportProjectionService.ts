/**
 * PassportProjectionService — §4/§21/§29/§30/§33.
 *
 * ONE Passport projection system (§4, §33): every Portava surface asks for the
 * appropriate context-specific view of a traveler instead of rebuilding
 * identity / availability / trust / social context. This service assembles the
 * §29 `PassportProjection` aggregate (TABLE 28) by CALLING the existing
 * canonical services — it owns no identity storage of its own.
 *
 * TWO hard rules baked in here:
 *   • Privacy filtering happens SERVER-SIDE before anything is returned (§4,
 *     §22, §30). A blocked / unavailable viewer never receives owner data.
 *   • Authorization is SERVER-PROJECTED (§30): the aggregate carries an explicit
 *     `capabilities` block (positive owner credentials + per-viewer action
 *     flags). The client renders those flags; it never re-derives policy such as
 *     "if trust > 60 show Make Plan".
 *
 * The viewer-context resolver (`resolvePassportViewerContext`) maps the
 * viewer↔owner relationship onto TABLE 5's `PassportViewerContext`, reusing the
 * canonical `resolveInteractionPermissions` engine (blocking, follows, trips,
 * account state, trust restrictions) rather than re-implementing any of it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveInteractionPermissions,
  type InteractionPermissions,
} from "../interactionPermissions.js";
import {
  loadOwnerFieldVisibility, isInCircle, isOnTripTogether,
  type CallerContext,
  type OwnerFieldVisibility,
} from "./PassportPrivacyGuard.js";
import { getSafeTrustSummary, getPublicTrustBadge } from "../trust/TrustPrivacyGuard.js";
import { buildExperienceGraphProjection, type ExperienceGraphProjection } from "./PassportExperienceGraphService.js";
import { getDisplayTrustScore, getTrustProfileResult, type TrustProfileRead } from "../trust/TrustScoreService.js";
import { getRestrictionState, type RestrictionState } from "../trust/TrustRestrictionService.js";
import { buildStats } from "./PassportMapService.js";
import { buildUnifiedStamps, filterUnifiedStamps, type UnifiedStamp, type StampSource } from "./UnifiedStampService.js";
import { loadMemoriesRead } from "./PassportMemoryService.js";
import { filterMemories } from "./PassportPrivacyGuard.js";
import { countUserTrips } from "../../domain/trips/services/tripCounts.js";
import { nameVisibilitySet, presentedName, sanitizeIdentity } from "../../lib/publicIdentity.js";
import { buildFeaturedJourney, type JourneyProjection, type JourneyPermissions } from "./PassportJourneyService.js";
import {
  buildSharedContext,
  type SharedContextProjection,
  type SharedContextPermissions,
} from "./SharedContextService.js";
import {
  buildTravelIdentity,
  filterTravelIdentityForViewer,
  type TravelIdentityProjection,
  type TravelIdentitySignals,
} from "./PassportTravelIdentityService.js";
import { buildReputationSummary, type ReputationSummary } from "./PassportReputationService.js";
import {
  listWindows,
  projectPublicWindows,
  isActive as isWindowActive,
  effectiveExpiry as windowEffectiveExpiry,
  type AvailabilityWindow,
  type ViewerRelationship as WindowViewerRelationship, windowRelationshipFromEdges,
} from "./OpenToPlansService.js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { LOCATE_FRIENDS_CREW_PRESENCE } from "../../lib/capability/registry.js";
import { resolveCapability } from "../../lib/capability/schemaCapability.js"; import { tripHasEnded } from "../../domain/trips/invariants/tripStatus.js"; import { tripsWithoutDates } from "../../lib/privacy/absenceDisclosure.js"; import { openTrips } from "../../domain/trips/policies/tripView.js";
import { logger as rootLogger } from "../../lib/logger.js"; import { readPairDirections } from "../../lib/exclusionSet.js"; import { ownerAvailabilityWithheld } from "../telegraph/availabilityInvisibility.js"; // lead ruling P-T1
import { THREAD_ALLOWED_STATUSES, isOneOf } from "../../lib/rentBuddyBookingStatus.js"; import { buddyPages } from "../../lib/buddyPages.js";

// The TABLE 24 owner field opt-outs now live in PassportPrivacyGuard so the
// projection and Shared Context share ONE reader. Re-exported for callers that
// imported the type from here.
export type { OwnerFieldVisibility } from "./PassportPrivacyGuard.js";

/**
 * §8 availability-windows capability flag (seeded OFF, migration 2260). A local
 * literal, matching routes/availability.ts, so check:flag-polarity can resolve
 * the argument to isFlagEnabled below (it does not follow imported constants).
 */
const OPEN_TO_PLANS_WINDOWS_FLAG = "open_to_plans_windows_enabled";

// ─────────────────────────────────────────────────────────────────────────────
// TABLE 5 — viewer context
// ─────────────────────────────────────────────────────────────────────────────

export type PassportViewerContext =
  | "self"
  | "public"
  | "follower"
  | "following"
  | "trip_crew"
  | "trip_host"
  | "buddy_customer"
  | "buddy_provider"
  | "event_group";

/** Subset of interaction permissions the projection layer consumes. */
export interface ViewerPermissions {
  relationshipLabel: string;
  isBlocked: boolean;
  isUnavailable: boolean;
  canViewProfile: boolean;
  canViewFullProfile: boolean;
  canSeeAvailability: boolean;
  canSeeTrips: boolean;
  canSeeMutuals: boolean;
  canSeeLocationContext: boolean;
  canSeeFriendOnlyPosts: boolean;
  canMessage: boolean;
  canSendMessageRequest: boolean;
  canFollow: boolean;
  canInviteToTripCrew: boolean; /** D-103 (verifier F1 on 1a0f6b7219): the two raw follow edges an availability window's audience is read from (windowRelationshipFor). Absent = no edge. */ viewerFollowsOwner?: boolean; ownerFollowsViewer?: boolean;
}

export interface ViewerResolution {
  context: PassportViewerContext;
  permissions: ViewerPermissions;
  sharedTrip: boolean;
  sharedEvent: boolean;
  ownerIsTripHost: boolean;
  buddyRole: "provider" | "customer" | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// TABLE 14 + TABLE 29 — capabilities & action eligibility
// ─────────────────────────────────────────────────────────────────────────────

/** Positive owner credentials (TABLE 14) — what the OWNER is permitted to do. */
export interface PassportPositiveCapabilities {
  canJoinPublicTrip: boolean;
  canHostTrip: boolean;
  canCreateLargePlan: boolean;
  canUseCrewLocation: boolean;
  canContributeLiveIntel: boolean;
  canBecomeBuddy: boolean;
}

/** Per-viewer action flags (TABLE 29) — what THIS viewer may do to the owner. */
export interface PassportViewerActions {
  can_follow: boolean;
  can_message: boolean;
  can_make_plan: boolean;
  can_invite_trip: boolean;
  can_view_availability: boolean;
  can_view_trust: boolean;
}

export interface PassportActionCapabilities {
  owner: PassportPositiveCapabilities;
  actions: PassportViewerActions;
}

// ─────────────────────────────────────────────────────────────────────────────
// §29 sub-projections
// ─────────────────────────────────────────────────────────────────────────────

export interface PassportIdentity {
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  coverUrl: string | null;
  verified: boolean;
  verificationLevel: string | null;
  homeCountry: string | null;
  homeBase: string | null;
  isOfficial: boolean;
}

export type TravelerStateKind =
  | "home"
  | "traveling"
  | "exploring"
  | "open_to_plans"
  | "at_event"
  | "with_crew"
  | "unavailable";

export interface TravelerState {
  state: TravelerStateKind;
  label: string;
  /** Broad city context only — never exact coordinates (§5, §23). */
  city: string | null;
  validFrom: string | null;
  expiresAt: string | null;
}

/**
 * The §8 explicit availability window (TABLE 8) currently active for the owner
 * and visible to this viewer. Projected from `availability_windows` via
 * OpenToPlansService, so it is EXPLICIT-only and expiry-checked on read (§7/§31).
 */
export interface ActiveAvailabilityWindow {
  type: string;
  startAt: string;
  endAt: string;
  intents: string[];
  groupPreference: string | null;
  maxTravelMinutes: number | null;
  /** TABLE 10 SocialAvailability the owner set on this window, if any. */
  socialAvailability: "open" | "maybe" | "crew_only" | "following_only" | "not_open" | null;
  /** COALESCE(expiresAt, endAt): the instant this window stops being current. */
  expiresAt: string;
}

export interface AvailabilityProjection {
  openToPlans: boolean;
  socialAvailability: "open" | "maybe" | "crew_only" | "following_only" | "not_open";
  /** Current quick-status window, filtered to non-expired (§31 "never render stale"). */
  currentWindow: { status: string; expiresAt: string | null } | null;
  /**
   * The §8 explicit availability window active now (TABLE 8), if the windows
   * feature is on and one is visible to this viewer under §7 rules. Distinct
   * from the legacy quick status + weekly grid — it carries intents, group
   * preference and travel radius, and expires on read.
   */
  explicitWindow: ActiveAvailabilityWindow | null;
  weekly: Record<string, string[]>;
  expiresAt: string | null;
}

export interface IntentProjection {
  current: string[];
  ttlExpiresAt: string | null;
  source: "explicit" | "inferred";
}

/**
 * TABLE 12 — one domain's trust presentation. Carries only a qualitative,
 * non-stigmatizing PRESENTATION word (§9/§10: "Do not make it a single universal
 * authorization number"; §34 "Not a Trust leaderboard"). The raw 0–100 domain
 * score NEVER leaves the server on this object.
 */
export interface DomainTrust {
  /** Stable key, e.g. "overall" | "traveler" | "trip_guest" | "trip_host" | "contributor" | "buddy". */
  key: string;
  /** Display label, e.g. "Trip Host". */
  domain: string;
  /**
   * Presentation word. Either a rating the domain earned — "Excellent" |
   * "Strong" | "Established" | "Building" | "New" — or, when no rating is owed,
   * "Not yet rated" (nothing measured), "Temporarily unavailable" (the profile
   * could not be read) or "Not applicable" (the domain does not apply).
   * `basis` says which, and is what the word is derived from.
   */
  presentation: string;
  /**
   * False when the domain does not apply to this user (e.g. Buddy for a
   * non-buddy). It has exactly this ONE meaning. "Not measured" is a different
   * statement about a person and lives in `basis` — repurposing this flag for
   * it would change the word a real person is shown, which is an owner
   * decision rather than a field.
   */
  applicable: boolean;
  /** What this domain's word rests on. See `domainTrustBasis`. */
  basis: DomainTrustBasis;
}

/**
 * WHAT ONE DOMAIN'S PRESENTATION WORD RESTS ON (§9/§10 "explainable").
 *
 *   unavailable     `trust_profiles` could not be READ. Whatever the word says,
 *                   it is not a statement about this person's trust.
 *   measured        every category the domain averages was present on the
 *                   profile — the word is a measurement.
 *   partial         some were present and some were the neutral substitution.
 *                   A mean of three real scores and one default is neither a
 *                   measurement nor a default, and saying so is the point.
 *   substituted     NONE was present. The word is the neutral 50's word — the
 *                   56-of-58 production case census-passport §3 measured.
 *   not_applicable  the domain does not apply at all (Buddy for a non-buddy).
 *                   Zero-of-zero inputs is vacuously "all measured", and
 *                   reporting THAT as `measured` would claim a domain nobody
 *                   scored had been scored.
 *
 * EXPORTED so its test exercises the shipped predicate rather than a copy of
 * it, for the same reason `trustConfidenceBasis` is.
 */
export type DomainTrustBasis =
  | "measured"
  | "partial"
  | "substituted"
  | "unavailable"
  | "not_applicable";

export function domainTrustBasis(
  state: TrustProfileRead["state"],
  measuredInputs: number,
  totalInputs: number,
): DomainTrustBasis {
  if (state === "unavailable") return "unavailable";
  if (totalInputs <= 0) return "not_applicable";
  if (measuredInputs <= 0) return "substituted";
  return measuredInputs >= totalInputs ? "measured" : "partial";
}

export interface TrustProjection {
  label: string;
  publicLevel: string;
  /** Numeric 0–100 exposed only where appropriate (§9) — self view. */
  score: number | null;
  /** Band, or `null` = NOT MEASURED (P50). See `passportTrustConfidence` at the foot of this file. */
  confidence: TrustConfidenceBand | null;
  /**
   * WHAT `confidence` WAS COMPUTED FROM. Added 2026-09-09 for census-trust P45
   * ("domain-specific/confidence-aware/explainable") and P50 ("an 82 with high
   * evidence is not an 82 with little").
   *
   * `confidence` USED TO BE derived from TRAVEL statistics — `stats.stamps +
   * stats.trips * 2 + verified` — under a comment that called it
   * "evidence-aware". It was aware of evidence about TRAVEL, not about TRUST: a
   * traveller with twenty stamps and zero trust events read `confidence:
   * "high"` over a trust score that was entirely the substituted neutral 50.
   * That formula is GONE (P50). `confidence` now comes only from migration
   * 2371's `evidence_weight` — the trust engine's own decay-weighted measure,
   * written by `measureEvidence` — through `passportTrustConfidence`.
   *
   * This field therefore no longer distinguishes two live derivations; it
   * reports WHICH ABSENCE produced a `null` band, which is the part a consumer
   * cannot recover from the band itself:
   *
   *   trust_evidence  a band was produced, and it is a measurement.
   *   travel_proxy    the profile was READ and the engine has recorded no
   *                   evidence measure at all (a pre-2371 row). The name is
   *                   kept because it is on the wire and a client types it;
   *                   nothing derives from travel any more.
   *   unavailable     `trust_profiles` could not be read. Nothing here is a
   *                   statement about this person.
   */
  confidenceBasis: "trust_evidence" | "travel_proxy" | "unavailable";
  /** `trust_profiles.evidence_weight` when the profile was read; null otherwise. */
  evidenceWeight?: number | null;
  /** `trust_profiles.evidence_count` when the profile was read; null otherwise. */
  evidenceCount?: number | null;
  strengths: string[];
  /** TABLE 12 per-domain trust presentations (never raw scores). */
  domains: DomainTrust[];
  /**
   * Ordered recovery advice (TrustPrivacyGuard.getSafeTrustSummary →
   * TrustRecoveryService.suggestedSteps, top 3) — OWNER-ONLY (§9/§10).
   *
   * These are second-person instructions to the SUBJECT about their own standing
   * ("Attend 3 more plans without cancelling"), and their mere PRESENCE
   * discloses that a trust category sits below neutral — i.e. that this user is
   * in recovery. That is not a fact another viewer may learn, so the key is
   * ABSENT for every non-self viewer context. On the owner's own view an EMPTY
   * array is authoritative ("nothing to recover"), the same way `score: null` is
   * an authoritative "no number here" rather than a missing read.
   */
  recoveryHints?: string[];
  /**
   * True when `label`, `publicLevel`, `strengths` and `domains` are the
   * NEW-ACCOUNT / neutral-50 defaults because `trust_profiles` could not be
   * READ — not because this traveller has no history. `unreadable` carries the
   * same fact at the projection level; this one rides with the section so a
   * consumer holding only the trust block still knows.
   */
  degraded?: boolean;
}

export interface CredentialProjection {
  key: string;
  label: string;
  detail: string | null;
  tier: "verified" | "positive";
}

export interface TravelStats {
  countries: number;
  cities: number;
  stamps: number;
  trips: number;
}

export interface StampProjection {
  /** Storage origin (v1_gps | v2_achievement). */
  source: string;
  /** TABLE 16 canonical provenance, derived server-side. */
  stampSource: StampSource;
  name: string | null;
  city: string | null;
  country: string | null;
  earnedAt: string | null;
  rarity: string | null;
  artworkUrl: string | null;
  verification: "verified" | "reported" | "decorative";
}

export interface PlanProjection {
  tripId: string;
  title: string;
  destinationCity: string | null;
  destinationCountry: string | null;
  startDate: string | null;
  endDate: string | null;
  visibility: string;
}

export interface MemoryProjection {
  id: string;
  title: string | null;
  city: string | null;
  country: string | null;
  category: string | null;
  photoUrl: string | null;
  earnedAt: string | null;
  tripId: string | null;
}

/** §29 aggregate (TABLE 28), plus a server-side `restricted` discriminator. */
/**
 * A section of the projection whose underlying read FAILED.
 *
 * Every name here corresponds to a field that is a CLAIM ABOUT A PERSON, and
 * whose failure mode is a zero or an empty array indistinguishable from the
 * truthful version of the same value.
 */
export type PassportUnreadableSection = "stats" | "stamps" | "memories" | "trust" | "trips" | "experience_graph";

export interface PassportProjection {
  userId: string;
  identity: PassportIdentity;
  travelerState?: TravelerState;
  availability?: AvailabilityProjection;
  intent?: IntentProjection;
  trust?: TrustProjection;
  credentials: CredentialProjection[];
  stats: TravelStats;
  stamps: StampProjection[];
  featuredJourney?: JourneyProjection;
  upcomingPlans: PlanProjection[];
  memories: MemoryProjection[];
  travelIdentity?: TravelIdentityProjection;
  sharedContext?: SharedContextProjection;
  /** P159 — the owner's own shape in CompassGraphEngine's Experience Graph; absent for every other viewer. */
  experienceGraph?: ExperienceGraphProjection;
  capabilities: PassportActionCapabilities;
  viewerContext: PassportViewerContext;
  /**
   * Sections whose underlying read FAILED, so the value carried for them is a
   * placeholder rather than a measurement.
   *
   * ── WHY A PASSPORT NEEDS THIS FIELD ──────────────────────────────────────
   * Absent it, `stats: { countries: 0, stamps: 0 }` and `memories: []` were the
   * projection's answer to BOTH "this traveller has earned nothing" and "the
   * table could not be read". They are not the same statement: the first is a
   * claim about a person and the second is a claim about our infrastructure,
   * and rendering the second as the first tells a traveller their record is
   * empty when it is merely unavailable.
   *
   * The reason it could go unnoticed for so long is mechanical: supabase-js
   * RESOLVES on a database error rather than rejecting, so a failed read
   * arrives as `{ data: null, error }`, the `?? []` turns it into an empty
   * collection, and the `try/catch` wrapped around it is dead code that never
   * fires. Nothing throws; nothing logs at the call site; the number is simply
   * wrong and confident.
   *
   * ABSENT when every read succeeded. Never used to widen or narrow what a
   * viewer may see — a degraded read stays fail-closed exactly as before; this
   * only stops the result being PRESENTED as a fact.
   */
  unreadable?: PassportUnreadableSection[];
  /** Present when privacy/blocking reduced the projection to a minimal card. */
  restricted?: { reason: string };
}

// ─────────────────────────────────────────────────────────────────────────────
// Viewer context
// ─────────────────────────────────────────────────────────────────────────────

/** Pure classifier — maps relationship facts onto TABLE 5. Exposed for tests. */
export function classifyViewerContext(input: {
  isSelf: boolean;
  isBlocked: boolean;
  relationshipLabel: string;
  sharedTrip: boolean;
  ownerIsTripHost: boolean;
  sharedEvent: boolean;
  buddyRole: "provider" | "customer" | null;
}): PassportViewerContext {
  if (input.isSelf) return "self";
  // A block collapses to the least-privileged context; the projection layer
  // additionally strips data, but the context must not leak a relationship.
  if (input.isBlocked) return "public";
  if (input.sharedTrip && input.ownerIsTripHost) return "trip_host";
  if (input.sharedTrip) return "trip_crew";
  if (input.buddyRole === "provider") return "buddy_provider";
  if (input.buddyRole === "customer") return "buddy_customer";
  if (input.sharedEvent) return "event_group";
  const rel = input.relationshipLabel;
  if (rel === "following" || rel === "mutual_follow" || rel === "friend") return "following";
  if (rel === "follower") return "follower";
  return "public";
}

function toViewerPermissions(p: InteractionPermissions): ViewerPermissions {
  const blocked = p.relationshipLabel === "blocked" || p.relationshipLabel === "blocks_you" || p.relationshipLabel === "mutual_block";
  return {
    relationshipLabel: p.relationshipLabel,
    isBlocked: blocked,
    isUnavailable: p.relationshipLabel === "unavailable",
    canViewProfile: p.canViewProfile,
    canViewFullProfile: p.canViewFullProfile,
    canSeeAvailability: p.canSeeAvailability,
    canSeeTrips: p.canSeeTrips,
    canSeeMutuals: p.canSeeMutuals,
    canSeeLocationContext: p.canSeeLocationContext,
    canSeeFriendOnlyPosts: p.canSeeFriendOnlyPosts,
    canMessage: p.canMessage,
    canSendMessageRequest: p.canSendMessageRequest,
    canFollow: p.canFollow,
    canInviteToTripCrew: p.canInviteToTripCrew, viewerFollowsOwner: !blocked && p.followEdges?.viewerFollowsTarget === true, ownerFollowsViewer: !blocked && p.followEdges?.targetFollowsViewer === true, // D-103: the edges, never across a block
  };
}

/** Determine whether owner + viewer are both on a trip now (a restored record of an ended trip is no current place) and whether the OWNER hosts it. */
async function resolveSharedTripRole(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string,
): Promise<{ sharedTrip: boolean; ownerIsTripHost: boolean }> {
  try {
    const [ownerTrips, viewerTrips] = await Promise.all([
      sc.from("trip_members").select("trip_id, role, permissions").eq("user_id", ownerId).neq("role", "invited").eq("status", "accepted"),
      sc.from("trip_members").select("trip_id, permissions").eq("user_id", viewerId).neq("role", "invited").eq("status", "accepted"),
    ]);
    const viewerSet = new Set(((viewerTrips as any).data ?? []).filter((r: any) => retainedAccessOf(r) !== "retained_record_only").map((r: any) => r.trip_id).filter(Boolean));
    const shared = (((ownerTrips as any).data ?? []) as any[]).filter((r) => viewerSet.has(r.trip_id) && retainedAccessOf(r) !== "retained_record_only");
    if (shared.length === 0) return { sharedTrip: false, ownerIsTripHost: false };
    const sharedIds = shared.map((r) => r.trip_id);
    // Owner hosts when they own any shared trip.
    const { data: owned } = await sc
      .from("trips")
      .select("id, owner_id")
      .in("id", sharedIds)
      .eq("owner_id", ownerId);
    return { sharedTrip: true, ownerIsTripHost: Array.isArray(owned) && owned.length > 0 };
  } catch {
    return { sharedTrip: false, ownerIsTripHost: false };
  }
}

/**
 * Booking statuses that mean a REAL buddy service relationship exists between
 * two people — the question `resolveBuddyRole` is actually asking.
 *
 * ── WHY THIS IS NOT A LOCAL LITERAL ANY MORE ────────────────────────────────
 * It used to be `["confirmed", "active", "completed", "in_progress"]`, and two
 * of those four are fiction:
 *
 *   • `active` is not a label of the `rent_buddy_booking_status` enum at all.
 *     The enum's fourteen labels are pending, confirmed, in_progress, completed,
 *     cancelled, disputed, declined, expired, cancelled_by_traveler,
 *     cancelled_by_buddy, completed_pending_traveler_confirmation, scheduled,
 *     requested, no_show_pending. Because this membership test runs in JS and
 *     not in the predicate, `active` did not raise 22P02 the way the same
 *     literal did in CompassAbuseDefenseEngine and interactionPermissions — it
 *     simply never matched anything. A dead literal, silent.
 *
 *   • `confirmed` is written by NO route in src/. `lib/rentBuddyBookingStatus.ts`
 *     records this: accept writes `scheduled` (rentABuddy.ts:2396). It is
 *     retained only because pre-existing rows may carry it.
 *
 * And the set OMITTED `scheduled` — the one and only status a canonically
 * accepted booking has. So for a booking between the two parties that had been
 * accepted but not yet started, this returned null and the viewer never reached
 * `buddy_provider` / `buddy_customer` at all. The three live values it did admit
 * (completed, in_progress) plus dead `confirmed` covered the session and after,
 * never the window between acceptance and start.
 *
 * The canonical set is `THREAD_ALLOWED_STATUSES` — the same statuses under which
 * the two parties are allowed a booking chat thread, which is precisely
 * "these two are in a service relationship". Reusing it rather than spelling a
 * fifth hand-rolled list is the point: this file has now been one of eight
 * places that got this enum wrong.
 */
export const BUDDY_RELATIONSHIP_STATUSES = THREAD_ALLOWED_STATUSES;

/**
 * Determine a buddy service relationship between owner and viewer, if any.
 *
 * FAIL-CLOSED ON AN UNREADABLE TABLE. `buddyRole` only ever ADDS context
 * (`classifyViewerContext` promotes to `buddy_provider` / `buddy_customer`), so
 * `null` is the least-privileged answer and is the right one when the read
 * fails. What was wrong before is that the failure was INVISIBLE: `.error` was
 * never bound, so supabase-js's resolved-error result was indistinguishable
 * from "no bookings", and the `try/catch` around it was dead code — a PostgREST
 * failure resolves, it does not throw. The error is now bound and logged.
 */
export async function resolveBuddyRole(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string,
): Promise<"provider" | "customer" | null> {
  const { pages, error: pageError } = await buddyPages(sc, "user_id", [ownerId, viewerId]);
  const theirs = [...pages.keys()];
  if (!pageError && !theirs.length) return null; // neither of them is a Buddy
  const { data, error } = pageError ? { data: null, error: pageError } : await sc
    .from("rent_buddy_bookings")
    .select("buddy_id, traveler_id, status")
    .in("buddy_id", theirs).in("traveler_id", [ownerId, viewerId]); // nobody books their own page
  if (error) {
    rootLogger.warn(
      { table: pageError ? "rent_buddy_profiles" : "rent_buddy_bookings", op: "select", code: (error as any).code ?? null, message: error.message },
      "resolveBuddyRole read failed — viewer context degrades to non-buddy (fail-closed)",
    );
    return null;
  }
  for (const r of ((data as any[]) ?? [])) {
    if (!isOneOf(BUDDY_RELATIONSHIP_STATUSES, r.status)) continue;
    if (pages.get(r.buddy_id) === ownerId && r.traveler_id === viewerId) return "provider"; // owner provides
    if (r.traveler_id === ownerId && pages.get(r.buddy_id) === viewerId) return "customer"; // owner is customer
  }
  return null;
}

/**
 * Resolve the viewer's context (TABLE 5) plus the permission surface the
 * projection layer needs. Reuses the canonical interaction-permission engine.
 */
export async function resolvePassportViewerContext(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string | null,
): Promise<ViewerResolution> {
  if (viewerId && viewerId === ownerId) {
    return {
      context: "self",
      permissions: {
        relationshipLabel: "self",
        isBlocked: false,
        isUnavailable: false,
        canViewProfile: true,
        canViewFullProfile: true,
        canSeeAvailability: true,
        canSeeTrips: true,
        canSeeMutuals: true,
        canSeeLocationContext: true,
        canSeeFriendOnlyPosts: true,
        canMessage: false,
        canSendMessageRequest: false,
        canFollow: false,
        canInviteToTripCrew: false,
      },
      sharedTrip: false,
      sharedEvent: false,
      ownerIsTripHost: false,
      buddyRole: null,
    };
  }

  // Unauthenticated viewer → public, no relationship queries needed.
  if (!viewerId) {
    return {
      context: "public",
      permissions: {
        relationshipLabel: "stranger",
        isBlocked: false,
        isUnavailable: false,
        canViewProfile: true,
        canViewFullProfile: false,
        canSeeAvailability: false,
        canSeeTrips: false,
        canSeeMutuals: false,
        canSeeLocationContext: false,
        canSeeFriendOnlyPosts: false,
        canMessage: false,
        canSendMessageRequest: false,
        canFollow: true,
        canInviteToTripCrew: false,
      },
      sharedTrip: false,
      sharedEvent: false,
      ownerIsTripHost: false,
      buddyRole: null,
    };
  }

  const raw = await resolveInteractionPermissions(sc, viewerId, ownerId);
  const permissions = toViewerPermissions(raw);

  // A block / unavailable target ends resolution at the least-privileged context.
  if (permissions.isBlocked || permissions.isUnavailable) {
    return {
      context: "public",
      permissions,
      sharedTrip: false,
      sharedEvent: raw.context.sharedEvent,
      ownerIsTripHost: false,
      buddyRole: null,
    };
  }

  const [{ sharedTrip, ownerIsTripHost }, buddyRole] = await Promise.all([
    raw.context.sharedTrip
      ? resolveSharedTripRole(sc, ownerId, viewerId)
      : Promise.resolve({ sharedTrip: false, ownerIsTripHost: false }),
    resolveBuddyRole(sc, ownerId, viewerId),
  ]);

  const context = classifyViewerContext({
    isSelf: false,
    isBlocked: permissions.isBlocked,
    relationshipLabel: permissions.relationshipLabel,
    sharedTrip,
    ownerIsTripHost,
    sharedEvent: raw.context.sharedEvent,
    buddyRole,
  });

  return { context, permissions, sharedTrip, sharedEvent: raw.context.sharedEvent, ownerIsTripHost, buddyRole };
}

// ─────────────────────────────────────────────────────────────────────────────
// Capabilities
// ─────────────────────────────────────────────────────────────────────────────

/** Trust facts the owner-capability derivation needs (already privacy-safe). */
export interface OwnerTrustFacts {
  publicLevel: string;
  verified: boolean;
  buddyVerified: boolean;
  restrictions: {
    hosting: boolean;
    privatePlan: boolean;
    messaging: boolean;
    locationPlan: boolean;
  };
}

/**
 * Map the owner's live restriction state (the same authoritative read every
 * action gate uses) onto the capability facts. A degraded read keeps
 * getRestrictionState's fail-closed posture on hosting/messaging, so a
 * transient error can never re-light a chip the gate itself would refuse.
 */
export function ownerRestrictionsFromState(state: RestrictionState): OwnerTrustFacts["restrictions"] {
  return {
    hosting: !state.canHost,
    privatePlan: !state.canJoinPrivatePlans,
    messaging: !state.canMessage,
    locationPlan: !state.canJoinLocationPlans,
  };
}

const LEVEL_RANK: Record<string, number> = {
  new_traveler: 0,
  building_trust: 1,
  reliable_traveler: 2,
  trusted_traveler: 3,
  highly_trusted: 4,
  city_trusted: 5,
};

/**
 * Positive owner capabilities (TABLE 14) — derived server-side from trust
 * level + active restrictions. These are the OWNER's credentials; they are NOT
 * an authorization the viewer's client may infer a policy from (§11, §30).
 */
export function buildOwnerCapabilities(facts: OwnerTrustFacts): PassportPositiveCapabilities {
  const rank = LEVEL_RANK[facts.publicLevel] ?? 0;
  const r = facts.restrictions;
  return {
    canJoinPublicTrip: !r.privatePlan && !r.locationPlan,
    canHostTrip: !r.hosting && rank >= 1,
    canCreateLargePlan: !r.hosting && rank >= 3,
    canUseCrewLocation: !r.locationPlan && rank >= 1,
    canContributeLiveIntel: rank >= 2,
    canBecomeBuddy: facts.buddyVerified || (facts.verified && rank >= 3),
  };
}

/**
 * Per-viewer action eligibility (TABLE 29). Server owns this — the client
 * renders the booleans and never re-derives them.
 */
export function buildViewerActions(
  permissions: ViewerPermissions,
  ownerCaps: PassportPositiveCapabilities,
): PassportViewerActions {
  if (permissions.isBlocked || permissions.isUnavailable) {
    return {
      can_follow: false,
      can_message: false,
      can_make_plan: false,
      can_invite_trip: false,
      can_view_availability: false,
      can_view_trust: false,
    };
  }
  const canInvite = permissions.canInviteToTripCrew;
  return {
    can_follow: permissions.canFollow,
    can_message: permissions.canMessage || permissions.canSendMessageRequest,
    // A plan needs BOTH a permitted viewer relationship AND an owner who can
    // actually join a plan — both computed server-side.
    can_make_plan: canInvite && ownerCaps.canJoinPublicTrip,
    can_invite_trip: canInvite,
    can_view_availability: permissions.canSeeAvailability,
    // Trust badge is contextual: viewable whenever the profile itself is.
    can_view_trust: permissions.canViewProfile,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Aggregate assembly helpers
// ─────────────────────────────────────────────────────────────────────────────

function norm(s: unknown): string {
  return typeof s === "string" ? s.trim().toLowerCase() : "";
}

/**
 * PassportViewerContext → PassportPrivacyGuard.CallerContext for stamp/memory gating.
 *
 * The "circle" tier must rest on a REAL, verified relationship. It deliberately
 * does NOT consult `canViewFullProfile`: the canonical interaction-permission
 * engine returns that as a literal `true` for every non-blocked viewer (it means
 * "the profile page is not gated", not "this viewer is in the owner's circle"),
 * so gating on it made `circle_only` equivalent to `public` for any stranger.
 *
 * `canSeeFriendOnlyPosts` is the canonical circle predicate: it is set from the
 * single `user_friendships` normalized-pair read in `resolveInteractionPermissions`
 * — the SAME verified membership reader that routes/passportStamps.ts and
 * routes/stamps.ts use to promote a caller to "circle". No second rule is
 * invented here. Absent a verified relationship the caller stays "public"
 * (fail closed).
 */
export function toCallerContext(context: PassportViewerContext, permissions: ViewerPermissions): CallerContext {
  if (context === "self") return "owner";
  if (context === "trip_crew" || context === "trip_host") return permissions.canSeeFriendOnlyPosts ? "circle_and_trip_crew" : "trip_crew"; // a trip together takes no friendship away
  if (permissions.canSeeFriendOnlyPosts) return "circle";
  return "public";
}

/**
 * Assemble the identity block.
 *
 * NAME VISIBILITY (universal display-name rule, `lib/publicIdentity.ts`): a
 * user's real/display name only leaves the API when THAT user has opted in via
 * `profile_privacy_settings.show_real_name`. The Passport projection is not
 * exempt — it is served to followers, buddies, trip crew AND to fully anonymous
 * callers (`GET /api/passport/:userId/projection`).
 *
 * The row is put through the canonical `sanitizeIdentity` choke point BEFORE any
 * name-derived field is read, rather than a second local predicate. That is
 * deliberate: every present and future name-derived field on this projection
 * (`name`, and any later `firstName` / `firstNameOnly` style field) must be
 * derived from `named`, never from `profile`, so it inherits the rule for free.
 * A hidden name yields null everywhere — including a first name, which is still
 * a real name and must not be leaked as a "safe" fragment.
 *
 * FAIL-CLOSED: `nameAllowed` comes from `nameVisibilitySet`, which returns an
 * EMPTY set on a query error, and never contains a user whose settings row is
 * missing or whose `show_real_name` is anything other than `true`. Unknown ⇒
 * hidden. `viewerId` short-circuits so the owner always sees their own name.
 *
 * Handle, avatar, badges, verification and home context are NOT affected.
 */
function buildIdentity(
  profile: Record<string, any>,
  permissions: ViewerPermissions,
  visibility: OwnerFieldVisibility,
  nameAllowed: Set<string>,
  viewerId: string | null,
): PassportIdentity {
  const isSelf = permissions.relationshipLabel === "self";
  const showAvatar = isSelf || profile.show_profile_picture_publicly !== false;
  // Home country / base are user-controlled (TABLE 24, §22). The owner always
  // sees their own. A non-owner sees the coarse country only while
  // show_home_country is on, and the home base only with a full-profile
  // relationship AND that same opt-in — a home base is a strict refinement of
  // the country ("Hanoi" discloses the country the owner just hid).
  const showHomeCountry = isSelf || visibility.showHomeCountry;
  const showHomeBase = isSelf || (permissions.canViewFullProfile && visibility.showHomeCountry);
  const named = sanitizeIdentity(profile, nameAllowed, viewerId);
  return {
    userId: profile.id,
    // census-compass CP-02: compose the CANONICAL rule rather than rebuilding it.
    // `named` has already had the viewer short-circuit and redaction applied by
    // sanitizeIdentity, so `allowed` is true here; presentedName adds the blank
    // check this site used to drop, which let a whitespace-only display_name
    // reach every consumer variant as a nameless person.
    name: presentedName(named, true),
    handle: profile.handle ?? profile.username ?? null,
    avatarUrl: showAvatar ? (profile.avatar_url ?? null) : null,
    coverUrl: profile.cover_photo_url ?? null,
    verified: profile.verified === true || Boolean(profile.verified_at),
    verificationLevel: profile.verification_level ?? null,
    homeCountry: showHomeCountry ? (profile.home_country ?? null) : null,
    homeBase: showHomeBase ? (profile.home_city ?? null) : null,
    isOfficial: profile.is_official === true,
  };
}

/** Current, non-stale quick availability. */
async function loadQuickStatus(
  sc: SupabaseClient,
  userId: string,
): Promise<{ status: string; expiresAt: string | null } | null> {
  try {
    const { data } = await sc
      .from("quick_availability_status")
      .select("status, expires_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (!data) return null;
    const row = data as any;
    if (row.expires_at && row.expires_at <= new Date().toISOString()) return null;
    return { status: row.status, expiresAt: row.expires_at ?? null };
  } catch {
    return null;
  }
}

function buildTravelerState(
  profile: Record<string, any>,
  quick: { status: string; expiresAt: string | null } | null,
  activeTrip: { city: string | null } | null,
  activity: TravelerActivity,
  permissions: ViewerPermissions,
  visibility: OwnerFieldVisibility,
): TravelerState {
  const isSelf = permissions.relationshipLabel === "self";
  // A non-owner needs BOTH a relationship that may see location context AND
  // the owner's show_current_city opt-in (TABLE 24, §22) — whichever source
  // the city came from (profile.current_city or the active trip), it is the
  // owner's current city.
  const showCity = isSelf || (permissions.canSeeLocationContext && visibility.showCurrentCity);
  const currentCity = norm(profile.current_city);
  const homeCity = norm(profile.home_city);

  let state: TravelerStateKind = "home";
  let city: string | null = null;
  // §5: every temporary state carries validFrom + expiration. Defaults null;
  // each derived state below sets its own bounds from the underlying record.
  let validFrom: string | null = null;
  let expiresAt: string | null = quick?.expiresAt ?? null;

  // Precedence (most specific/actionable first). An explicit "busy" always wins
  // — the traveler has said not to bother them, so no activity overrides it.
  // Otherwise the concrete real-time activities (§5) rank above the coarse
  // traveling / open-to-plans reads, which rank above the default home.
  if (quick?.status === "busy") {
    state = "unavailable";
  } else if (activity.atEvent) {
    state = "at_event";
    // Broad event city is ordinary Passport context, still gated below.
    city = activity.atEvent.city;
    validFrom = activity.atEvent.startsAt;
    expiresAt = activity.atEvent.endsAt;
  } else if (activity.withCrew) {
    state = "with_crew";
    // Crew session location is purpose-bound Presence (§23/§25) — never a city here.
    validFrom = activity.withCrew.startedAt;
    expiresAt = activity.withCrew.expiresAt;
  } else if (activity.exploring) {
    state = "exploring";
    // Trip-stop coordinates are purpose-bound Presence (§23/§25) — never a city here.
    validFrom = activity.exploring.arrivedAt;
    expiresAt = activity.exploring.departsAt;
  } else if (activeTrip) {
    state = "traveling";
    city = activeTrip.city;
  } else if (currentCity && currentCity !== homeCity) {
    state = "traveling";
    city = profile.current_city ?? null;
  } else if (quick && (quick.status === "open_to_plans" || quick.status === "free_tonight" || quick.status === "free_now")) {
    state = "open_to_plans";
  } else if (profile.open_to_meet === true) {
    state = "open_to_plans";
  }

  // City is projected only when the viewer may see location context (§5/§23).
  // The human-readable label must honor the SAME gate — otherwise a viewer with
  // the structured `city` field nulled would still read "Traveling · Da Nang".
  const displayCity = showCity ? city : null;

  const labels: Record<TravelerStateKind, string> = {
    home: "Home",
    traveling: displayCity ? `Traveling · ${displayCity}` : "Traveling",
    exploring: "Exploring",
    open_to_plans: "Open to Plans",
    at_event: displayCity ? `At Event · ${displayCity}` : "At Event",
    with_crew: "With Crew",
    unavailable: "Unavailable",
  };

  return {
    state,
    label: labels[state],
    city: displayCity,
    validFrom,
    expiresAt,
  };
}

/** TABLE 5 viewer context → the §7 window visibility relationship. */
export function toWindowViewerRelationship(context: PassportViewerContext): WindowViewerRelationship {
  switch (context) {
    case "self": return "self";
    case "follower": return "follower";
    case "following": return "following";
    // Trip crew/host are the "crew" relationship for window visibility.
    case "trip_crew":
    case "trip_host": return "crew";
    // Buddy/event/public relationships get only public windows.
    default: return "public";
  }
}

/**
 * The §8 explicit availability window active NOW for the owner and visible to
 * this viewer, or null. Gated by the windows feature flag (fail-closed): when
 * off, the aggregate carries no window and the legacy quick-status/grid still
 * apply. §7 (explicit-only, visibility) and §31 (expiry-on-read) are enforced by
 * OpenToPlansService — for a non-self viewer via projectPublicWindows (explicit
 * + visible + non-expired), for the owner via their own active windows.
 */
async function loadActiveExplicitWindow(
  sc: SupabaseClient,
  userId: string,
  context: PassportViewerContext, followEdges?: WindowFollowEdges | null,
): Promise<ActiveAvailabilityWindow | null> {
  try {
    if (!(await isFlagEnabled(sc, OPEN_TO_PLANS_WINDOWS_FLAG))) return null;
    const nowMs = Date.now();
    const relationship = windowRelationshipFor(context, followEdges); // D-103 + L3: from the raw follow edges
    let candidates: AvailabilityWindow[];
    if (relationship === "self") {
      // The owner sees their own active windows regardless of visibility, but
      // the aggregate is EXPLICIT-only (§7): an inferred (plan_derived) window is
      // a private "Free tonight?" prompt, never the owner's shared availability.
      const own = await listWindows(sc, userId, { includeExpired: false, nowMs });
      candidates = own.filter((w) => w.source === "explicit" && isWindowActive(w, nowMs));
    } else {
      // projectPublicWindows already applies §7 (explicit-only + visibility) and
      // §31 (non-expired); narrow to those actually active (already started).
      const visible = await projectPublicWindows(sc, userId, relationship, nowMs);
      candidates = visible.filter((w) => isWindowActive(w, nowMs));
    }
    if (candidates.length === 0) return null;
    // Soonest-ending active window is the current one.
    candidates.sort((a, b) => windowEffectiveExpiry(a) - windowEffectiveExpiry(b));
    const w = candidates[0];
    return {
      type: w.type,
      startAt: w.startAt,
      endAt: w.endAt,
      intents: Array.isArray(w.intents) ? w.intents.slice(0, 8) : [],
      groupPreference: w.groupPreference,
      maxTravelMinutes: w.maxTravelMinutes,
      socialAvailability: w.socialAvailability,
      expiresAt: new Date(windowEffectiveExpiry(w)).toISOString(),
    };
  } catch {
    return null;
  }
}

async function buildAvailability(
  sc: SupabaseClient,
  userId: string,
  quick: { status: string; expiresAt: string | null } | null,
  explicitWindow: ActiveAvailabilityWindow | null,
): Promise<AvailabilityProjection> {
  let weekly: Record<string, string[]> = {};
  let openToMeet = false;
  try {
    const { data } = await sc.from("user_availability").select("weekly_days, open_to_meet").eq("user_id", userId).maybeSingle();
    if (data) {
      weekly = ((data as any).weekly_days ?? {}) as Record<string, string[]>;
      openToMeet = (data as any).open_to_meet === true;
    }
  } catch {
    /* tolerate */
  }
  // An active explicit window is the strongest signal (§8): its openToPlans and
  // socialAvailability override the coarse legacy reads when present.
  const openToPlans = explicitWindow != null || openToMeet || (quick != null && quick.status !== "busy");
  const social: AvailabilityProjection["socialAvailability"] =
    explicitWindow?.socialAvailability ?? (openToPlans ? "open" : "not_open");
  // The aggregate expiry is the SOONEST of the quick-status and window expiries —
  // never render either as current past its horizon (§31).
  const expiryCandidates = [quick?.expiresAt ?? null, explicitWindow?.expiresAt ?? null].filter(
    (x): x is string => typeof x === "string",
  );
  const expiresAt = expiryCandidates.length
    ? expiryCandidates.reduce((a, b) => (a <= b ? a : b))
    : null;
  return {
    openToPlans,
    socialAvailability: social,
    currentWindow: quick,
    explicitWindow,
    weekly,
    expiresAt,
  };
}

function buildIntent(
  profile: Record<string, any>,
  quick: { status: string; expiresAt: string | null } | null,
  explicitWindow: ActiveAvailabilityWindow | null,
): IntentProjection | undefined {
  // §8: an explicit window's intents are the current temporary intent and carry
  // the window's TTL. They take precedence over the profile's availability_tags.
  if (explicitWindow && explicitWindow.intents.length > 0) {
    return {
      current: explicitWindow.intents.slice(0, 8),
      ttlExpiresAt: explicitWindow.expiresAt,
      source: "explicit",
    };
  }
  const tags: string[] = Array.isArray(profile.availability_tags) ? profile.availability_tags.filter(Boolean) : [];
  if (tags.length === 0) return undefined;
  return {
    current: tags.slice(0, 8),
    ttlExpiresAt: quick?.expiresAt ?? null,
    source: "explicit",
  };
}

/**
 * Non-stigmatizing presentation word for a 0–100 domain score (§10, TABLE 12).
 * Deliberately avoids "low/poor/weak", so a low but MEASURED score is described
 * without stigma. It is only ever called on a score with a basis — see
 * `wordForBasis`, which is what decides whether a word is owed at all.
 */
function presentationWord(score: number): string {
  if (score >= 80) return "Excellent";
  if (score >= 65) return "Strong";
  if (score >= 50) return "Established";
  if (score >= 35) return "Building";
  return "New";
}

/**
 * THE WORD A DOMAIN HAS EARNED, which is not always a rating word.
 *
 * `presentationWord` answers "what does this score read as". That is the wrong
 * question when there is no score. The neutral 50 is a placeholder the trust
 * engine substitutes so arithmetic downstream has a number — it is not an
 * observation about a person, and running it through the rating vocabulary
 * turned it into one: every account on a seeded-off trust engine read
 * "Established" in all six domains, which is a claim nothing supports.
 *
 * So the basis chooses the word:
 *
 *   substituted     NO category was measured. "Not yet rated" — an absence of
 *                   records, stated as an absence (§10, non-stigmatizing), not
 *                   a rating and not an alarming zero.
 *   unavailable     `trust_profiles` could not be READ. "Temporarily
 *                   unavailable" — a different fact from never having been
 *                   rated, and it must not borrow the same words, because one
 *                   of them says something about the person and the other says
 *                   something about the database.
 *   not_applicable  "Not applicable", unchanged.
 *   measured        the word the score earned.
 *   partial         also the word the score earned. A mean of real scores and
 *                   substituted ones IS partly a measurement; `basis` says so
 *                   and the client's note says so in words. Withholding the
 *                   word here would discard real observations.
 *
 * This is presentation only. `applicable`, `basis` and the numeric score are
 * untouched on every branch — a domain that is not yet rated still APPLIES to
 * this person, and `applicable: false` keeps its one meaning ("this domain does
 * not apply", Buddy for a non-buddy). Collapsing the two would change the flag
 * clients key their layout off.
 */
function wordForBasis(basis: DomainTrustBasis, score: number): string {
  if (basis === "not_applicable") return "Not applicable";
  if (basis === "unavailable") return "Temporarily unavailable";
  if (basis === "substituted") return "Not yet rated";
  return presentationWord(score);
}

function mean(...xs: number[]): number {
  const vals = xs.filter((x) => Number.isFinite(x));
  if (vals.length === 0) return 50;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/**
 * TABLE 12 — project the nine canonical category scores into per-domain trust
 * PRESENTATIONS (no raw numbers reach the viewer). Categories still default to
 * the neutral 50 when there is no trust profile, matching the trust engine's
 * own neutral default, but that number no longer reaches the viewer as a word:
 * a domain with no measured category reads "Not yet rated". The old behaviour
 * — "a brand-new account reads 'Established' everywhere rather than an alarming
 * zero" — avoided the alarming zero by making a claim instead. "Not yet rated"
 * avoids both. See `wordForBasis`.
 */
/*
 * EXPORTED so its tests exercise the SHIPPED projection rather than a copy of
 * it — the same reason `domainTrustBasis` and `trustConfidenceBasis` are
 * exported. A test that reimplements the rule it is checking passes whatever
 * the rule does, and the Q1 null-coercion hazard is precisely the kind of
 * defect a reimplementation would reproduce rather than catch.
 */
export function buildDomainTrust(
  overallScore: number,
  /** A category value may be `null` = NOT SCORED (Q1). See `measuredValue`. */
  categories: Record<string, number | null> | null | undefined,
  isBuddy: boolean,
  state: TrustProfileRead["state"],
  overallMeasured: boolean,
): DomainTrust[] {
  /**
   * Q1, owner decision 2026-09-22: a category may now be `null` = NOT SCORED,
   * and `null` MUST NOT reach `Number()` before it is tested.
   *
   * `Number(null)` is 0 and `Number.isFinite(0)` is true. So the previous
   * one-liner would have classified every unscored category as a MEASURED ZERO
   * — reporting `basis: "measured"` and wording it "New" — which is the single
   * worst outcome available: the harshest possible rating, presented as a
   * measurement, about a person nobody measured. (`undefined` was safe by
   * accident, because `Number(undefined)` is NaN; `null` is not.)
   *
   * An unscored category therefore takes exactly the path an ABSENT one always
   * took: `isMeasured` is false, `c()` yields the neutral substitute, the basis
   * comes out `substituted` or `partial`, and Q3's `wordForBasis` presents
   * "Not yet rated" rather than a rating word. That is deliberate reuse — the
   * null case flows into the vocabulary that already exists for it rather than
   * introducing a second one.
   */
  const measuredValue = (k: string): number | null => {
    const raw = (categories as Record<string, number | null> | undefined)?.[k];
    if (raw === null || raw === undefined) return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  };
  const c = (k: string): number => measuredValue(k) ?? 50;
  // The SAME test `c` applies, asked separately so the answer does not depend on
  // the order the domains happen to read their categories in — `respect_safety`
  // feeds three domains and must report identically to each.
  const isMeasured = (k: string): boolean => measuredValue(k) !== null;
  const basisOf = (...keys: string[]): DomainTrustBasis =>
    domainTrustBasis(state, keys.filter(isMeasured).length, keys.length);

  // The basis is computed FIRST and the word is chosen from it. Asking
  // `presentationWord` for a word and then labelling it with a basis is how a
  // substituted 50 came to read "Established" beside a basis that said it was
  // not measured: the two answers were produced independently and could
  // disagree. Here one cannot contradict the other, because one is derived from
  // the other.
  const row = (
    key: string,
    domain: string,
    score: number,
    basis: DomainTrustBasis,
  ): DomainTrust => ({ key, domain, presentation: wordForBasis(basis, score), applicable: true, basis });

  const domains: DomainTrust[] = [
    row("overall", "Overall", overallScore, domainTrustBasis(state, overallMeasured ? 1 : 0, 1)),
    row("traveler", "Traveler",
      mean(c("respect_safety"), c("communication"), c("location_honesty"), c("passport_authenticity")),
      basisOf("respect_safety", "communication", "location_honesty", "passport_authenticity")),
    row("trip_guest", "Trip Guest",
      mean(c("plan_attendance"), c("respect_safety"), c("communication")),
      basisOf("plan_attendance", "respect_safety", "communication")),
    row("trip_host", "Trip Host", c("host_quality"), basisOf("host_quality")),
    row("contributor", "Contributor",
      mean(c("content_quality"), c("community_value"), c("guide_accuracy")),
      basisOf("content_quality", "community_value", "guide_accuracy")),
    // Buddy is a contextual projection (§20): "Not applicable" unless the user
    // actually offers a buddy service. A domain that does not apply has no
    // inputs, so `basisOf()` reports not_applicable rather than a vacuous
    // "measured".
    isBuddy
      ? row("buddy", "Buddy",
          mean(c("host_quality"), c("respect_safety"), c("communication")),
          basisOf("host_quality", "respect_safety", "communication"))
      : { key: "buddy", domain: "Buddy", presentation: "Not applicable", applicable: false, basis: basisOf() },
  ];
  return domains;
}

/**
 * What `confidence` rests on. EXPORTED so its test exercises the shipped
 * predicate rather than a copy of it — a test that reimplements the rule it is
 * checking passes whatever the rule does.
 *
 *   unavailable    trust_profiles could not be READ. Whatever `confidence`
 *                  says, it is not a statement about this person's trust.
 *   trust_evidence the profile was read AND carries migration 2371's own
 *                  measure. Includes ZERO: a profile that was read and holds no
 *                  evidence HAS been measured, which is a different answer from
 *                  never having been measured, and collapsing the two is the
 *                  conflation this field exists to prevent.
 *   travel_proxy   no trust evidence available, so `confidence` came from
 *                  stamps/trips/verified — evidence about TRAVEL, not trust.
 */
export function trustConfidenceBasis(
  state: TrustProfileRead["state"],
  evidenceWeight: number | null | undefined,
  evidenceCount: number | null | undefined,
): TrustProjection["confidenceBasis"] {
  if (state === "unavailable") return "unavailable";
  if (state !== "ok") return "travel_proxy";
  return evidenceCount != null || evidenceWeight != null ? "trust_evidence" : "travel_proxy";
}

/**
 * P50 — `stats` is DELIBERATELY NOT A PARAMETER. Travel statistics used to be
 * the input this function measured trust from; removing them from the
 * signature is what makes the fabricated formula unreconstructable here rather
 * than merely unused. `verified` survives only as a LABEL suffix, never as a
 * term in a score.
 */
async function buildTrust(
  sc: SupabaseClient,
  userId: string,
  context: PassportViewerContext,
  verified: boolean,
  isBuddy: boolean,
): Promise<TrustProjection> {
  // P50. `confidence` is NOT computed here any more. It used to be a weighted
  // sum of stamps, trips and the verified flag — travel volume dressed as trust
  // evidence — and it is now read from the trust engine's own measure BELOW,
  // after the profile read, by `passportTrustConfidence`. `stats` and
  // `verified` no longer reach it at all, which is the point: this service has
  // no business measuring trust.

  // The canonical category scores + overall drive the TABLE 12 per-domain
  // presentation for EVERY context (public included) — domains carry only words,
  // never numbers, so they are safe to project to any viewer (§9/§10).
  // The `.catch` arm is the LAST resort, not the failure path: a PostgREST
  // failure RESOLVES, so it fires only on a genuine throw. The unreadable case
  // now arrives as `state: "unavailable"` and is REPORTED (`degraded`) rather
  // than silently taking the new-account default — a Highly Trusted traveller
  // shown to their peers as "New Traveler" is a claim about a person made out
  // of a database hiccup.
  const profileRead = await getTrustProfileResult(sc, userId).catch(
    () => ({ state: "unavailable", reason: "threw" }) as TrustProfileRead,
  );
  const profile = profileRead.state === "ok" ? profileRead.profile : null;
  const degraded = profileRead.state === "unavailable";

  // `null` evidence on an `ok` profile is a pre-2371 row — "not measured" is a
  // different answer from "measured, nothing there".
  const evidenceWeight = profileRead.state === "ok" ? profileRead.profile.evidenceWeight : null;
  const evidenceCount = profileRead.state === "ok" ? profileRead.profile.evidenceCount : null;
  const confidenceBasis = trustConfidenceBasis(profileRead.state, evidenceWeight, evidenceCount);
  // P50 — the band, from the trust engine's own decay-weighted evidence, or
  // `null` when there is no measurement to band. `confidenceBasis` says which
  // of the two "not measured" reasons applies (`unavailable` vs
  // `travel_proxy`, whose name now means "the engine recorded no evidence"),
  // and `degraded` says so again at the section level.
  const confidence = passportTrustConfidence(profileRead.state, evidenceWeight);
  // Q1: `overall_score` is now nullable (= NOT SCORED). The null test comes
  // FIRST and separately, because `Number(null)` is 0 and `Number.isFinite(0)`
  // is true — so the finite check alone would call an unscored profile
  // "measured" and hand `buildDomainTrust` a hard 0, publishing the Overall
  // domain as a measured "New". With the null caught here, `overallMeasured` is
  // false, the basis is `substituted`, and Q3's `wordForBasis` prints
  // "Not yet rated" — the same vocabulary the category domains use.
  const overallRaw = profile?.overall_score;
  const overallMeasured =
    !!profile && overallRaw !== null && overallRaw !== undefined && Number.isFinite(Number(overallRaw));
  const overallForDomains = overallMeasured ? Number(overallRaw) : 50;
  // Explainability at the level the words are SHOWN. `presentation` is
  // unchanged on every branch — see `DomainTrust.applicable` for why the
  // substituted domains keep both their word and their flag.
  const domains = buildDomainTrust(
    overallForDomains,
    // Widened for Q1: the cast used to say `number`, which would have hidden
    // every NULL from the compiler at exactly the seam that has to notice them.
    profile?.categories as Record<string, number | null> | undefined,
    isBuddy,
    profileRead.state,
    overallMeasured,
  );

  if (context === "public") {
    const badge = await getPublicTrustBadge(sc, userId);
    // Non-stigmatizing copy for a NEW TRAVELLER (§10) — decided by the
    // authoritative public level, not by a travel-volume sum.
    //
    // P50, the server half of P45's defect. This line used to read
    // `confidence === "low"`, so the fabricated band OVERRODE the measured
    // verdict: a traveller whose `trust_profiles` row says `trusted` but who
    // had few stamps was published to the world as "New Traveler". The
    // vocabulary is unchanged — `publicTrustLabel("new_traveler")` IS
    // "New Traveler", so for a genuine new traveller this selects the same
    // string `badge.label` already carried; what changes is that a MEASURED
    // level now wins over a constant. Choosing different WORDS for these bands
    // is the owner's standing D-WORD decision and is untouched here.
    const label = badge.level === "new_traveler"
      ? (verified ? "New Traveler · Verified" : "New Traveler")
      : badge.label;
    // Verifier finding 7 (2026-10-06): the raw evidence numbers are the trust
    // engine's internals — the count includes negative events, so a stranger
    // watching it move learns WHEN one landed, and weight against count
    // reveals recency. census-trust A1/A3/C20: a non-owner sees the band and
    // its basis, never the numbers. They ride only on the owner's own view.
    return {
      label, publicLevel: badge.level, score: null, confidence,
      confidenceBasis,
      strengths: badge.strengths, domains,
      ...(degraded || badge.profileUnavailable ? { degraded: true } : {}),
    };
  }

  const summary = await getSafeTrustSummary(sc, userId);
  // The `confidence === "low" &&` conjunct that used to stand here was
  // REDUNDANT, not load-bearing: when `publicLevel` is `new_traveler` the
  // title-cased fallback spells "New Traveler" too, so dropping the fabricated
  // band changes this branch's output for NO input. The `· Verified` suffix is
  // the only difference the conjunct ever made, and it made it on travel
  // volume rather than on whether the account is verified.
  const label = summary.publicLevel === "new_traveler"
    ? (verified ? "New Traveler · Verified" : "New Traveler")
    : (summary.publicLevel.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()));

  // Numeric score is exposed only on the owner's own view (§9). It reads THE
  // canonical display helper (getDisplayTrustScore = rounded
  // trust_profiles.overall_score) — the exact same source and rounding the
  // identity card and Rent-a-Buddy card read through lib/trustScore, so the
  // three surfaces can never show different numbers.
  //
  // Recovery hints ride the SAME `context === "self"` gate, and deliberately not
  // "reached the safe-summary path": the early return above only peels off the
  // `public` context, so every RELATIONSHIP context (follower / following /
  // trip_crew / trip_host / buddy_customer / buddy_provider / event_group) also
  // reads getSafeTrustSummary here. Those viewers are not the owner, and hints
  // are advice to the owner whose presence would disclose that they are in
  // recovery — so the key is omitted entirely for them.
  let score: number | null = null;
  let recoveryHints: string[] | undefined;
  if (context === "self") {
    recoveryHints = summary.recoveryHints;
    try {
      score = await getDisplayTrustScore(sc, userId);
    } catch {
      score = null;
    }
  }

  return {
    label, publicLevel: summary.publicLevel, score, confidence,
    confidenceBasis,
    // Owner-only, like `score` (see the public branch above for why).
    ...(context === "self" ? { evidenceWeight, evidenceCount } : {}),
    strengths: summary.strengths, domains,
    ...(recoveryHints ? { recoveryHints } : {}),
    ...(degraded || summary.profileUnavailable ? { degraded: true } : {}),
  };
}

function buildCredentials(
  profile: Record<string, any>,
  trust: TrustProjection,
  stats: TravelStats,
  reputation: ReputationSummary | null,
  buddyRep: BuddyReputation | null,
): CredentialProjection[] {
  const creds: CredentialProjection[] = [];
  if (profile.verified === true || profile.verified_at) {
    creds.push({ key: "identity", label: "Identity Verified", detail: null, tier: "verified" });
  }
  // Established account (age > ~180 days).
  if (profile.created_at) {
    const ageDays = (Date.now() - new Date(profile.created_at).getTime()) / 86_400_000;
    if (Number.isFinite(ageDays) && ageDays >= 180) {
      creds.push({ key: "established", label: "Established Account", detail: null, tier: "positive" });
    }
  }
  for (const s of trust.strengths.slice(0, 2)) {
    creds.push({ key: `strength_${norm(s)}`, label: s, detail: "Good standing", tier: "positive" });
  }
  if (stats.trips > 0) {
    creds.push({
      key: "trip_experience",
      label: "Trip Experience",
      detail: `${stats.trips} trip${stats.trips === 1 ? "" : "s"}`,
      tier: "positive",
    });
  }
  // §20 / TABLE 13 — Contributor credential (qualified, non-paid contributions).
  if (reputation && reputation.totalContributions > 0 && reputation.level >= 2) {
    creds.push({
      key: "contributor",
      label: reputation.levelLabel,
      detail: `${reputation.acceptedReports} accepted report${reputation.acceptedReports === 1 ? "" : "s"}`,
      tier: "positive",
    });
  }
  // §20 / TABLE 13 — "Host Reputation · 4.8", only with real review evidence.
  if (buddyRep && buddyRep.rating != null) {
    creds.push({
      key: "host_reputation",
      label: "Host Reputation",
      detail: buddyRep.rating.toFixed(1),
      tier: "positive",
    });
  }
  // §20 — "Knows <city> well" city expertise from legitimate contribution history.
  for (const city of reputation?.cityExpertise ?? []) {
    creds.push({
      key: `city_expertise_${norm(city)}`,
      label: `Knows ${city} well`,
      detail: null,
      tier: "positive",
    });
  }
  return creds;
}

function mapStamp(s: UnifiedStamp): StampProjection {
  return {
    source: s.source,
    // TABLE 16 provenance + verification, derived from the live source_type /
    // verification_level by UnifiedStampService — NOT hard-coded. A self-inserted
    // v1 stamp (verification_level='unverified') surfaces as "reported" and can
    // never impersonate a verified travel fact (§12).
    stampSource: s.stampSource,
    name: s.name,
    city: s.city,
    country: s.country,
    earnedAt: s.earnedAt,
    rarity: s.rarity,
    artworkUrl: s.artworkUrl,
    verification: s.verification,
  };
}

/**
 * Host/Buddy reputation from the canonical rent_buddy_profiles row (§20). Returns
 * null when the user offers no buddy service — which both marks the TABLE 12
 * Buddy domain "Not applicable" and withholds the "Host Reputation" credential.
 * A rating is surfaced only with real review evidence (review_count > 0): §20
 * "reputation should reflect usefulness and qualified real-world evidence, not
 * follower count alone".
 */
export interface BuddyReputation {
  rating: number | null;
  reviews: number;
  completedBookings: number;
}
async function loadBuddyReputation(sc: SupabaseClient, userId: string): Promise<BuddyReputation | null> {
  try {
    const { data } = await sc
      .from("rent_buddy_profiles")
      .select("average_rating, review_count, completed_bookings")
      .eq("user_id", userId)
      .maybeSingle();
    if (!data) return null;
    const row = data as any;
    const reviews = Number(row.review_count ?? 0);
    const ratingNum = row.average_rating != null ? Number(row.average_rating) : NaN;
    return {
      // Only expose a rating backed by at least one real review.
      rating: reviews > 0 && Number.isFinite(ratingNum) ? ratingNum : null,
      reviews: Number.isFinite(reviews) ? reviews : 0,
      completedBookings: Number(row.completed_bookings ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

/** Load passport visibility preferences (best-effort). */
/**
 * The THREE-state read of the owner's collection visibility preferences.
 *
 * `prefs: null, readFailed: false` means the owner never set a preference —
 * the documented default is "public", so `tierPermits` admits everyone. That
 * default is only defensible when the row was actually LOOKED FOR and was not
 * there. supabase-js RESOLVES on a database error, so before `readFailed`
 * existed a failed read arrived as `{ data: null, error }`, `?? null` collapsed
 * it onto the same `null`, and the shelf of an owner who set
 * `stamps_visible = 'private'` was projected to a stranger — built entirely
 * out of a database hiccup. The `try/catch` that used to wrap this read never
 * fired, because nothing was ever thrown.
 */
interface VisibilityPrefsRead {
  prefs: Record<string, any> | null;
  /** True when the preference row could not be READ (not merely absent). */
  readFailed: boolean;
}

async function loadVisibilityPrefs(sc: SupabaseClient, userId: string): Promise<VisibilityPrefsRead> {
  const { data, error } = await sc
    .from("passport_visibility_preferences")
    .select("stamps_visible, memories_visible")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    rootLogger.warn(
      { err: error, userId },
      "passport: passport_visibility_preferences unreadable — collections withheld from non-owners",
    );
    return { prefs: null, readFailed: true };
  }
  return { prefs: (data as any) ?? null, readFailed: false };
}

/**
 * Collection gate, fail-closed on an unreadable preference row.
 *
 * The owner always sees their own passport (an unreadable preference row is not
 * a reason to hide someone's own content from them); every other caller is
 * DENIED when the tier could not be read.
 */
function collectionPermits(
  read: VisibilityPrefsRead,
  key: "stamps_visible" | "memories_visible",
  caller: CallerContext,
): boolean {
  if (caller === "owner") return true;
  if (read.readFailed) return false;
  return tierPermits((read.prefs as any)?.[key], caller);
}

/**
 * Which passport COLLECTIONS this caller may aggregate over (§22 / TABLE 24).
 *
 * This is the very gate step 7 (stamps) and step 9 (memories) of
 * `buildPassportProjection` apply, exposed so a second read surface — the §9
 * Yearbook — enforces the identical boundary instead of inventing one. There is
 * one rule (`tierPermits`) and one preference read (`loadVisibilityPrefs`); this
 * only composes them, so a viewer can never be shown more by the aggregate than
 * by the yearbook or the reverse.
 *
 * Fail-closed inputs: an unreadable preference row withholds BOTH collections
 * from every non-owner caller and says so via `readFailed` — exactly as the
 * aggregate does, so the two surfaces stay identical even in the degraded case.
 * (This paragraph used to claim "fail-closed" while describing the opposite:
 * the null it produced took the default "public" tier and SHOWED the shelf.)
 */
export interface PassportCollectionVisibility {
  stamps: boolean;
  memories: boolean;
  /**
   * True when the answer above is a REFUSAL forced by an unreadable preference
   * row, not the owner's setting. A caller that flattens this into "the owner
   * hid it" tells the viewer something about a PERSON that is actually a
   * statement about the database.
   */
  readFailed?: boolean;
}

/**
 * The one place the preference read is turned into a visibility answer, so the
 * aggregate (step 7/9) and the §9 Yearbook cannot drift.
 *
 * FAIL-CLOSED on an unreadable preference row, and deliberately so: the value
 * withheld is the owner's own privacy choice, and "public" is the only default
 * that can LEAK. The owner still sees their own shelf — `tierPermits` never
 * consults the tier for the owner — so the degraded case costs a stranger a
 * view, never the owner their passport.
 */
function visibilityFromPrefs(
  read: VisibilityPrefsRead,
  caller: CallerContext,
  showStamps: boolean | null,
): PassportCollectionVisibility {
  if (read.readFailed) {
    const own = caller === "owner";
    return { stamps: own, memories: own, readFailed: true };
  }
  return {
    stamps: (caller === "owner" || showStamps === true) && tierPermits(read.prefs?.stamps_visible, caller),
    ...(showStamps === null && caller !== "owner" ? { readFailed: true } : {}),
    memories: tierPermits(read.prefs?.memories_visible, caller),
  };
}

export async function loadCollectionVisibility(
  sc: SupabaseClient,
  userId: string,
  caller: CallerContext,
): Promise<PassportCollectionVisibility> {
  const [prefs, showStamps] = await Promise.all([
    loadVisibilityPrefs(sc, userId),
    caller === "owner" ? true : loadOwnerFieldVisibility(sc, userId).then(fields => fields.showStamps),
  ]);
  return visibilityFromPrefs(prefs, caller, showStamps);
}

/** Does a collection-level "public|friends_only|private" tier permit this caller? */
function tierPermits(tier: string | null | undefined, caller: CallerContext): boolean {
  const t = norm(tier);
  if (caller === "owner") return true;
  if (!t || t === "public") return true;
  if (t === "private") return false;
  // friends_only / circle_only / followers → circle or trip_crew only.
  return isInCircle(caller) || isOnTripTogether(caller);
}

async function buildUpcomingPlans(
  sc: SupabaseClient,
  userId: string,
  context: PassportViewerContext,
  viewerId: string | null,
): Promise<PlanProjection[]> {
  // Plans use PER-PLAN visibility (§16), not the blanket trips gate that
  // governs travel history: a trip that is shown on the profile is told to
  // those who may open its page (openTrips), and to nobody else (§34 non-goal:
  // a Passport is no second door to a trip).
  const isSelf = context === "self";
  const tripIds = new Set<string>();
  try {
    const [members, owned] = await Promise.all([
      sc.from("trip_members").select("trip_id, permissions").eq("user_id", userId).neq("role", "invited").eq("status", "accepted"),
      sc.from("trips").select("id").eq("owner_id", userId),
    ]);
    for (const r of ((owned as any).data ?? []) as any[]) if (r.id) tripIds.add(r.id);
    for (const r of ((members as any).data ?? []) as any[]) if (r.trip_id) { if (retainedAccessOf(r) === "retained_record_only") tripIds.delete(r.trip_id); else tripIds.add(r.trip_id); } // plans are the trips somebody is on now: not a restored record, also when its trip was opened again
  } catch {
    return [];
  }
  if (tripIds.size === 0) return [];

  let rows: any[] = [];
  try {
    const { data } = await sc
      .from("trips")
      .select("id, owner_id, title, destination_city, destination_country, start_date, end_date, timezone, status, visibility, show_on_profile, show_exact_dates, show_destination_city")
      .in("id", Array.from(tripIds))
      .in("status", ["planning", "upcoming", "active"]);
    rows = ((data as any[]) ?? []).filter((t) => !tripHasEnded(t)); // past its last day it is no plan any more
  } catch {
    return [];
  }

  const open = isSelf ? null : await openTrips(sc, viewerId, rows); const undated = isSelf ? new Set<string>() : await tripsWithoutDates(sc, viewerId, rows);
  return rows
    .filter((t) => {
      if (isSelf) return true;
      if (t.show_on_profile === false) return false; // Plans default private/followers (TABLE 24)
      // Kept off the Passport also for those who may open it: whoever is on the
      // trip finds it among their own. Of the rest, those this viewer may open.
      return open !== null && open.has(t.id);
    })
    .map((t) => {
      const showDates = isSelf || (t.show_exact_dates !== false && !undated.has(t.id)); // §6.3: not when somebody will be away
      return {
        tripId: t.id,
        title: t.title ?? "Trip",
        destinationCity: open?.get(t.id) === "visitor" && t.show_destination_city === false ? null : t.destination_city ?? null, // as its page tells it
        destinationCountry: t.destination_country ?? null,
        startDate: showDates ? (t.start_date ?? null) : null,
        endDate: showDates ? (t.end_date ?? null) : null,
        visibility: String(t.visibility ?? "private"),
      };
    });
}

/** The trip of their own the user is on now, with its city, as far as this viewer may know: for anybody else one that is kept on the profile and whose page they may open (openTrips), and no city when that page hides it. */
async function loadActiveTrip(sc: SupabaseClient, userId: string, viewerId: string | null): Promise<{ city: string | null } | null> {
  try {
    const { data: owned } = await sc
      .from("trips")
      .select("id, owner_id, destination_city, status, end_date, timezone, visibility, show_on_profile, show_destination_city")
      .eq("owner_id", userId)
      .eq("status", "active")
      .order("start_date", { ascending: false }).limit(50);
    const now = ((owned ?? []) as any[]).filter((t) => t.destination_city && !tripHasEnded(t)), open = await openTrips(sc, viewerId, now), trip = now.find((t) => open.get(t.id) === "organizer" || (t.show_on_profile !== false && open.has(t.id))); if (trip) return { city: open.get(trip.id) === "visitor" && trip.show_destination_city === false ? null : trip.destination_city }; // past its last day it is over, also while "active" is stored
  } catch {
    /* tolerate */
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Real-time traveler-state signals (§5): exploring / at_event / with_crew.
//
// §5 requires that Passport separate PERMANENT identity from TEMPORARY traveler
// state, and that every temporary state carry `validFrom` + expiration semantics.
// buildTravelerState (below) previously only ever produced home / traveling /
// open_to_plans / unavailable and always left `validFrom` null. These loaders
// derive the three activity states from CANONICAL records — never invented, and
// always time-bounded so a stale activity can never read as "now" (§31):
//
//   • exploring  — an active trip stop in progress: a route_stops row the owner
//                  has ARRIVED at, still within its planned departure window.
//   • at_event   — an event the owner RSVP'd "going" to that is happening now
//                  (started, not yet ended, in a live state).
//   • with_crew  — an active, un-expired Locate/crew session the owner has
//                  opted into and not left.
//
// Location boundary (§23/§25): `at_event` may surface the event's BROAD city as
// ordinary Passport context (subject to the same show_current_city gate as every
// other city here). `with_crew` and `exploring` are purpose-bound Presence — the
// crew session and the trip-stop coordinates belong to Locate/Crew, never to an
// ordinary Passport read — so those states expose NO city at all.
// ─────────────────────────────────────────────────────────────────────────────

/** The highest-priority real-time activity a traveler is currently engaged in. */
interface TravelerActivity {
  atEvent: { city: string | null; startsAt: string | null; endsAt: string } | null;
  withCrew: { startedAt: string | null; expiresAt: string } | null;
  exploring: { arrivedAt: string | null; departsAt: string } | null;
}

const NO_ACTIVITY: TravelerActivity = { atEvent: null, withCrew: null, exploring: null };

/** Event states in which an RSVP'd event is genuinely happening (not draft/cancelled/archived). */
const LIVE_EVENT_STATES = new Set(["open", "full", "waitlist", "started"]);

/** An event the user RSVP'd "going" to that is happening right now (bounded by ends_at). */
async function loadActiveRsvpEvent(
  sc: SupabaseClient,
  userId: string,
  nowIso: string, reader: ActivityReader,
): Promise<TravelerActivity["atEvent"]> {
  const { data: rsvps } = await sc
    .from("event_rsvps")
    .select("event_id, status")
    .eq("user_id", userId)
    .eq("status", "going");
  const ids = ((rsvps as any[]) ?? []).map((r) => r.event_id).filter(Boolean);
  if (ids.length === 0) return null;
  const { data: events } = await sc
    .from("events")
    .select("id, circle_id, trip_id, host_id, city, starts_at, ends_at, state, visibility, verified_only, trust_score_min, age_min, age_max")
    .in("id", ids);
  // Happening now: live state, started, and an explicit end still in the future.
  // An event with no ends_at cannot be time-bounded, so it never becomes an
  // unbounded "At Event" — §5 requires expiration semantics.
  const live = ((events as any[]) ?? []).filter(
    (e) =>
      LIVE_EVENT_STATES.has(String(e.state)) &&
      typeof e.starts_at === "string" && e.starts_at <= nowIso &&
      typeof e.ends_at === "string" && e.ends_at >= nowIso,
  );
  if (live.length === 0) return null;
  // Prefer the event ending soonest — the most concretely "now" — of those whose own page opens to the reader.
  live.sort((a, b) => String(a.ends_at).localeCompare(String(b.ends_at)));
  const e = (reader.isSelf ? live : await withOpenPage(sc, live, reader.viewerId))[0]; if (!e) return null;
  return { city: e.city ?? null, startsAt: e.starts_at ?? null, endsAt: String(e.ends_at) };
}

// ─────────────────────────────────────────────────────────────────────────────
// The §5 `with_crew` signal — a read of ANOTHER FEATURE'S storage
// ─────────────────────────────────────────────────────────────────────────────
//
// `locate_friends_members` / `locate_friends_sessions` belong to Locate My
// Friends (Map spec §12), created and flagged by migration
// 2219_locate_friends_sessions.sql. This file is OUTSIDE that feature, so every
// read of them here is a cross-feature read and is subject to the capability
// contract in lib/capability:
//
//     capability = FLAG_ENABLED && SCHEMA_CAPABILITY_READY,   fail-closed
//
// Until this gate existed the read was unconditional. Because the Passport
// assembler is shared, that meant Safe Return — whose route reaches this file
// through buildConsumerProjection(db, "safety", …) — issued a SELECT against a
// disabled feature's storage on every safety-contact passport request, and then
// discarded the result (the safety variant projects handle/verified/blocked and
// no traveler state at all). Applying 2219 to production on 2026-09-08 made
// that SELECT succeed. It did not make it authorised.
//
// THREE GATES, IN THIS ORDER, ALL FAIL-CLOSED:
//
//   1. CONSUMER CONTRACT.  A caller that does not project a traveler state
//      declares `crewSignal: "excluded"` and the read never happens on its
//      path, flag or no flag. Safe Return does exactly this — it is the
//      OWNERSHIP half of the fix: Safe Return does not depend on Locate My
//      Friends, so its contract says so instead of relying on a flag that
//      someone may one day turn on.
//   2. AUDIENCE.  `with_crew` is Map spec §23 purpose-bound Presence: "this
//      person is inside a temporary group location-sharing session right now,
//      from X until Y". A viewer who may not see the owner's location context
//      (§23 / TABLE 24 `show_current_city`) does not get a location-derived
//      state either — the label is not a city, but it is still built out of
//      location storage.
//   3. CAPABILITY.  `locate_friends_enabled` ON **and** 2219's tables and
//      columns present. `off` / `absent` / `unreadable` / `missing` /
//      `unknown` all refuse; see lib/capability/schemaCapability.ts.
//
// A refusal is not an error state: the traveler state simply falls through to
// its non-crew derivation, which touches no Locate storage.

/**
 * Where a projection may take the `with_crew` signal from.
 *
 *   "capability" — Locate My Friends storage MAY be read, behind gates 2 and 3.
 *   "excluded"   — it may not be read at all, on any path, for this projection.
 */
export type CrewSignalSource = "capability" | "excluded";

/**
 * The flag the crew signal is gated on, named here as a literal on purpose:
 * this module is the registered consumer of that capability, and a consumer
 * that reaches its flag only through an imported object cannot be checked
 * against the flag it claims to honour. The assertion below fails loudly if the
 * registry entry is ever repointed at a different flag.
 */
const LOCATE_FRIENDS_CAPABILITY_FLAG = "locate_friends_enabled";
if (LOCATE_FRIENDS_CREW_PRESENCE.flag !== LOCATE_FRIENDS_CAPABILITY_FLAG) {
  throw new Error(
    `PassportProjectionService gates the §5 crew signal on ${LOCATE_FRIENDS_CAPABILITY_FLAG}, but ` +
      `lib/capability/registry.ts declares LOCATE_FRIENDS_CREW_PRESENCE.flag = ${LOCATE_FRIENDS_CREW_PRESENCE.flag}.`,
  );
}

/**
 * Gate 3. `true` only when `locate_friends_enabled` is ON in this database AND
 * 2219's schema answers the probe. Never throws: `resolveCapability` classifies
 * every failure as a refusal, and a thrown client is caught here as one too.
 */
async function locateFriendsCrewCapabilityEnabled(sc: SupabaseClient): Promise<boolean> {
  try {
    const verdict = await resolveCapability(sc as any, LOCATE_FRIENDS_CREW_PRESENCE);
    return verdict.enabled === true;
  } catch (err) {
    rootLogger.error(
      { err, capability: LOCATE_FRIENDS_CAPABILITY_FLAG },
      "passport: crew-presence capability could not be resolved — the §5 with_crew signal is REFUSED (fail-closed)",
    );
    return false;
  }
}

/**
 * An active, un-expired Locate/crew session the user has opted into and not
 * left. CALLERS MUST HAVE CLEARED ALL THREE GATES — `loadTravelerActivity` is
 * the only caller and does exactly that.
 *
 * A driver error is NOT "no session": it is an unusable answer, so it refuses
 * explicitly rather than falling out of an ignored `error` field as an empty
 * list. Both are fail-closed for disclosure; only one says so.
 */
async function loadActiveCrewSession(
  sc: SupabaseClient,
  userId: string,
  nowIso: string,
): Promise<TravelerActivity["withCrew"]> {
  const { data: members, error: membersError } = await sc
    .from("locate_friends_members")
    .select("session_id, left_at")
    .eq("user_id", userId)
    .is("left_at", null);
  if (membersError) return null;
  const ids = ((members as any[]) ?? []).map((m) => m.session_id).filter(Boolean);
  if (ids.length === 0) return null;
  const { data: sessions, error: sessionsError } = await sc
    .from("locate_friends_sessions")
    .select("id, started_at, expires_at, ended_at")
    .in("id", ids)
    .is("ended_at", null)
    .gt("expires_at", nowIso);
  if (sessionsError) return null;
  const active = ((sessions as any[]) ?? []).filter((s) => typeof s.expires_at === "string");
  if (active.length === 0) return null;
  // Soonest-expiring active session bounds the state.
  active.sort((a, b) => String(a.expires_at).localeCompare(String(b.expires_at)));
  const s = active[0];
  return { startedAt: s.started_at ?? null, expiresAt: String(s.expires_at) };
}

/** A trip stop the owner has arrived at and is still within the planned departure window. */
async function loadActiveTripStop(
  sc: SupabaseClient,
  userId: string,
  nowIso: string,
): Promise<TravelerActivity["exploring"]> {
  const { data: plans } = await sc
    .from("route_plans")
    .select("id, status")
    .eq("owner_user_id", userId)
    .eq("status", "active");
  const planIds = ((plans as any[]) ?? []).map((p) => p.id).filter(Boolean);
  if (planIds.length === 0) return null;
  const { data: stops } = await sc
    .from("route_stops")
    .select("route_plan_id, checkpoint_status, arrived_at, planned_arrival_time, planned_departure_time")
    .in("route_plan_id", planIds)
    .eq("checkpoint_status", "arrived");
  // In progress now: arrived, still before the planned departure, and (if a
  // planned arrival exists) already past it. A stop with no planned departure
  // cannot be bounded, so it never becomes an unbounded "Exploring".
  const inProgress = ((stops as any[]) ?? []).filter(
    (s) =>
      typeof s.planned_departure_time === "string" && s.planned_departure_time >= nowIso &&
      (s.planned_arrival_time == null || s.planned_arrival_time <= nowIso),
  );
  if (inProgress.length === 0) return null;
  inProgress.sort((a, b) => String(a.planned_departure_time).localeCompare(String(b.planned_departure_time)));
  const s = inProgress[0];
  return {
    arrivedAt: s.arrived_at ?? s.planned_arrival_time ?? null,
    departsAt: String(s.planned_departure_time),
  };
}

/** What `loadTravelerActivity` needs to decide whether the crew signal is loadable. */
export interface CrewSignalGate {
  /** Gate 1 — the consumer's declared contract. */
  readonly source: CrewSignalSource;
  /** Gate 2 — may this viewer receive location-derived context about the owner? */
  readonly viewerMaySeePresence: boolean;
}

/**
 * Gates 1 and 2, as a pure function so the decision is testable without a
 * database and cannot drift from the comment above. `true` means "the
 * capability may now be resolved", never "the read may happen".
 */
export function crewSignalMayBeLoaded(gate: CrewSignalGate): boolean {
  return gate.source === "capability" && gate.viewerMaySeePresence;
}

/**
 * Load the activity signals in parallel; any failure degrades to "no signal".
 *
 * What somebody does right now is for friends and people on a trip with them (gate 2, for all three signals:
 * owner decision of 2026-12-26). The crew signal is loaded ONLY when gate 1 passes too and the Locate My Friends
 * capability resolves enabled. The other two read Passport's own storage (`event_rsvps`/`events`,
 * `route_plans`/`route_stops`), and an event is told of only to whom its own page opens.
 */
async function loadTravelerActivity(
  sc: SupabaseClient,
  userId: string,
  gate: CrewSignalGate, reader: ActivityReader,
): Promise<TravelerActivity> {
  if (!gate.viewerMaySeePresence) return NO_ACTIVITY; const nowIso = new Date().toISOString();
  const crew = crewSignalMayBeLoaded(gate)
    ? locateFriendsCrewCapabilityEnabled(sc).then((ok) =>
        ok ? loadActiveCrewSession(sc, userId, nowIso) : null,
      )
    : Promise.resolve(null);
  const [atEvent, withCrew, exploring] = await Promise.all([
    loadActiveRsvpEvent(sc, userId, nowIso, reader).catch(() => null),
    crew.catch(() => null),
    loadActiveTripStop(sc, userId, nowIso).catch(() => null),
  ]);
  return { atEvent, withCrew, exploring };
}

/**
 * Derive light Travel-DNA signals from a set of unified stamps.
 *
 * Exported because the §9 Yearbook derives the SAME signals from a single
 * year's slice of the same stamps — one derivation rule, so a per-year reading
 * and the current reading can never disagree about what a stamp means.
 */
export function deriveTravelSignals(stamps: UnifiedStamp[], countriesCount: number, hiddenGems: number): TravelIdentitySignals {
  let nightlife = 0;
  let food = 0;
  const tags = new Set<string>();
  for (const s of stamps) {
    const t = norm(s.stampType) + " " + norm(s.name);
    if (t.includes("night") || t.includes("bar") || t.includes("club")) nightlife++;
    if (t.includes("food") || t.includes("cuisine") || t.includes("restaurant") || t.includes("eat")) food++;
    if (s.stampType) tags.add(norm(s.stampType));
  }
  return {
    interestTags: Array.from(tags).slice(0, 12),
    hiddenGemCount: hiddenGems,
    nightlifeCount: nightlife,
    foodCount: food,
    countriesCount,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// buildPassportProjection
// ─────────────────────────────────────────────────────────────────────────────

const PROJECTION_PROFILE_COLUMNS =
  "id, username, handle, display_name, name, avatar_url, cover_photo_url, verified, verified_at, verification_level, " +
  "home_city, home_country, current_city, is_official, is_private, passport_visibility, show_profile_picture_publicly, " +
  "interests, availability_tags, spoken_languages, travel_pace, planning_style, budget_style, travel_group_style, " +
  "open_to_meet, buddy_verified_at, created_at";

export interface BuildProjectionOptions {
  /** Inject a resolver (tests) — defaults to the real relationship engine. */
  resolveViewerContext?: (
    sc: SupabaseClient,
    ownerId: string,
    viewerId: string | null,
  ) => Promise<ViewerResolution>;
  /** Pre-loaded profile row (avoids a round trip when the caller has it). */
  profileRow?: Record<string, any> | null; /** Whether the passport is open to this viewer (PassportAudience.ts): anything but "open" gets the short card. For the passport itself; a surface that shows less of a person has a gate of its own and leaves this out. */ audience?: PassportAudience;
  /**
   * Whether this projection may take its §5 `with_crew` signal from Locate My
   * Friends storage at all. Defaults to `"capability"` (read it, behind the
   * flag + schema capability and the viewer's location gate).
   *
   * A consumer that does not project a traveler state must pass `"excluded"`,
   * so the cross-feature read never happens on its path even if
   * `locate_friends_enabled` is later turned on. `routes/safeReturn.ts` does.
   */
  crewSignal?: CrewSignalSource;
}

// Keep the same disclosure decision for full Passports and traveler rows.
async function readPassportIdentity(
  sc: SupabaseClient,
  userId: string,
  viewerId: string | null,
  opts: BuildProjectionOptions,
) {
  // 1. Owner profile.
  let profile = opts.profileRow ?? null;
  if (!profile) {
    try {
      const { data } = await sc.from("profiles").select(PROJECTION_PROFILE_COLUMNS).eq("id", userId).maybeSingle();
      profile = (data as any) ?? null;
    } catch {
      profile = null;
    }
  }
  if (!profile) return null;

  // 2. Viewer context + permissions (server-side authority), alongside the
  //    owner's TABLE 24 location opt-outs (the self view ignores them).
  const resolver = opts.resolveViewerContext ?? resolvePassportViewerContext;
  const [resolution, ownerVisibility] = await Promise.all([
    resolver(sc, userId, viewerId),
    loadOwnerFieldVisibility(sc, userId),
  ]);
  const { context, permissions } = resolution;

  // Name visibility is resolved through the canonical choke point for EVERY
  // consumer of this aggregate, before the identity block is assembled — the
  // restricted/blocked card below is built from the same `identity`.
  const nameAllowed = await nameVisibilitySet(sc, [userId]);
  const identity = buildIdentity(profile, permissions, ownerVisibility, nameAllowed, viewerId);
  const closed = closedReason(permissions, opts.audience);
  return { profile, context, permissions, identity, ownerVisibility, closed };
}

/** Traveler lists omit closed subjects entirely and expose just these four fields. */
export async function buildPassportListIdentity(
  sc: SupabaseClient,
  userId: string,
  viewerId: string | null,
  opts: BuildProjectionOptions,
) {
  const subject = await readPassportIdentity(sc, userId, viewerId, opts);
  if (!subject || subject.closed) return null;
  const { name, handle, avatarUrl, verified } = subject.identity;
  return { identity: { name, handle, avatarUrl, verified } };
}

/**
 * Assemble the §29 aggregate for `userId` as seen by `viewerId` (null = public).
 * All privacy filtering is applied here, server-side, before returning.
 */
export async function buildPassportProjection(
  sc: SupabaseClient,
  userId: string,
  viewerId: string | null,
  opts: BuildProjectionOptions = {},
): Promise<PassportProjection | null> {
  const subject = await readPassportIdentity(sc, userId, viewerId, opts);
  if (!subject) return null;
  const { profile, context, permissions, identity, ownerVisibility, closed } = subject;
  const isSelf = context === "self";
  const callerCtx = toCallerContext(context, permissions);

  // 3. Blocked / unavailable / not open to this viewer → minimal restricted card (§4/§22/§30).
  if (closed) { const pair = permissions.isUnavailable ? await readPairDirections(sc, viewerId ?? "", userId) : null; const nameless = pair ? !pair.ok || pair.aBlockedB || pair.bBlockedA : ["blocks_you", "mutual_block"].includes(permissions.relationshipLabel); // the engine answers "unavailable" before it asks about blocks, so they are read here; unread is not "no block"
    const ownerCaps = buildOwnerCapabilities({
      publicLevel: "new_traveler",
      verified: identity.verified,
      buddyVerified: false,
      restrictions: { hosting: false, privatePlan: false, messaging: false, locationPlan: false },
    });
    return {
      userId,
      identity: { ...identity, homeBase: null, homeCountry: null, ...(closed === "private" ? { avatarUrl: null, coverUrl: null } : {}), ...(nameless ? { name: null, handle: null, avatarUrl: null, coverUrl: null } : {}) }, // a private person is shown as in the preview of their profile (toPrivateProfilePreview): no picture; whoever was blocked is not told by whom; the one who blocked still sees the name (GET /me/blocks, which unblocking uses, names them in every case)
      credentials: [],
      stats: { countries: 0, cities: 0, stamps: 0, trips: 0 },
      stamps: [],
      upcomingPlans: [],
      memories: [],
      capabilities: { owner: ownerCaps, actions: buildViewerActions({ ...permissions, isUnavailable: true }, ownerCaps) }, // a closed card offers nothing
      viewerContext: context,
      restricted: { reason: closed },
    };
  }

  // 4. Shared canonical reads (in parallel).
  const [statsRaw, tripCount, unified, quick, prefsRead, restrictionState, reputation, buddyRep] = await Promise.all([
    // The `.catch` arms below are the LAST resort, not the failure path: a
    // PostgREST failure resolves, so these fire only on a genuine throw. Both
    // now report `readFailed` so the two ways of not-seeing-the-data converge
    // on the same honest answer instead of on a confident zero.
    buildStats(sc, userId).catch(
      () => ({ countries: 0, cities: 0, hiddenGemStamps: 0, totalStamps: 0, readFailed: true } as any),
    ),
    // `count: null` is the honest answer countUserTrips now gives when a
    // source read failed. The `.catch` arm matches it rather than the old
    // confident zero: a thrown client and a failed query are the same
    // not-knowing, and neither is "this traveller has taken no trips".
    countUserTrips(sc, userId).catch(() => ({ count: null, unavailable: true as const })),
    buildUnifiedStamps(sc, userId, isSelf ? undefined : { shownTo: viewerId }).catch(
      () => ({ stamps: [] as UnifiedStamp[], count: 0, readFailed: true } as any),
    ),
    loadQuickStatus(sc, userId),
    loadVisibilityPrefs(sc, userId),
    // The owner's ACTIVE trust restrictions — never throws (degraded reads
    // resolve fail-closed on hosting/messaging inside the service).
    getRestrictionState(sc, userId),
    // §20 reputation (city expertise + contribution summary) for credentials.
    buildReputationSummary(sc, userId).catch(() => null),
    // Buddy/host reputation presence — drives the TABLE 12 Buddy domain
    // applicability and the §20 "Host Reputation" credential.
    loadBuddyReputation(sc, userId),
  ]);

  const stats: TravelStats = {
    countries: statsRaw.countries ?? 0,
    cities: statsRaw.cities ?? 0,
    stamps: unified.count ?? 0,
    // Still a number on the wire — the field is typed `number` and every
    // consumer renders it. The ZERO is what `unreadable` below qualifies, so a
    // client can show "—" instead of "0 trips" for someone with nine.
    trips: tripCount.count ?? 0,
  };

  // Sections whose numbers above are placeholders because the read did not
  // happen. Collected here, next to the reads, rather than inferred later from
  // a zero — a zero is exactly the thing that cannot be distinguished.
  const unreadable: PassportUnreadableSection[] = [];
  const markUnreadable = (s: PassportUnreadableSection) => {
    if (!unreadable.includes(s)) unreadable.push(s);
  };
  if (statsRaw.readFailed === true) markUnreadable("stats");
  if (unified.readFailed === true) markUnreadable("stamps");
  // A trip count that could not be determined. `trips: 0` above is a
  // placeholder, and this is what says so — the Passport's whole purpose is to
  // be a record of where someone has been, and telling them they have been
  // nowhere is the one wrong answer that surface must not give.
  if (tripCount.count === null) markUnreadable("trips");

  // The owner's COLLECTION-level visibility, resolved through the same helper
  // the Yearbook uses. An unreadable preference row withholds both collections
  // from a non-owner (see visibilityFromPrefs) — and that withholding is named
  // here rather than left to look like "this traveller has no stamps".
  const collectionVisibility = visibilityFromPrefs(prefsRead, callerCtx, ownerVisibility.showStamps);
  if (!collectionVisibility.stamps) stats.stamps = 0;
  if (collectionVisibility.readFailed === true) {
    if (!collectionVisibility.stamps) markUnreadable("stamps");
    if (!collectionVisibility.memories) markUnreadable("memories");
  }

  // 5. Traveler state + availability + intent (availability/intent gated).
  // Gate 2 for the activity signals: the SAME location test `buildTravelerState`
  // applies to a city (§23 / TABLE 24), resolved here because the read has to
  // be decided before it is issued, not filtered after.
  const viewerMaySeePresence =
    isSelf || (permissions.canSeeLocationContext && ownerVisibility.showCurrentCity);
  const [activeTrip, activity] = await Promise.all([
    loadActiveTrip(sc, userId, viewerId ?? null),
    loadTravelerActivity(sc, userId, {
      source: opts.crewSignal ?? "capability",
      viewerMaySeePresence,
    }, { isSelf, viewerId: viewerId ?? null }),
  ]);
  const ownerWithheld = !isSelf && (await ownerAvailabilityWithheld(userId, sc)); const travelerState = buildTravelerState(ownerWithheld ? { ...profile, open_to_meet: false } : profile, ownerWithheld ? null : quick, activeTrip, activity, permissions, ownerVisibility); // lead ruling P-T1: an invisible owner's quick status and open-to-meet do not set another viewer's traveller state

  let availability: AvailabilityProjection | undefined;
  let intent: IntentProjection | undefined;
  if (isSelf || (permissions.canSeeAvailability && !ownerWithheld)) { // lead ruling P-T1: an invisible owner's availability reaches no other viewer; unreadable consent withholds
    // §8: an explicit availability window (visible to this viewer under §7) is
    // projected into the aggregate alongside the legacy quick-status/grid.
    const explicitWindow = await loadActiveExplicitWindow(sc, userId, context, permissions);
    availability = await buildAvailability(sc, userId, quick, explicitWindow);
    intent = buildIntent(profile, quick, explicitWindow);
  } else if (windowAudienceBeyondPublic(context, permissions)) { const w = ownerWithheld ? null : await loadActiveExplicitWindow(sc, userId, context, permissions); if (w) { availability = explicitWindowOnlyAvailability(w); intent = buildIntent({}, null, w); } } // D-103 (verifier F1 on 1a0f6b7219): canSeeAvailability names no follow term, so a mutual follow (or a viewer the owner follows) reaches ONLY the explicit window its audience admits — never the quick status, weekly grid or profile tags

  // 6. Trust + credentials.
  const trust = await buildTrust(sc, userId, context, identity.verified, buddyRep !== null);
  // A trust block built from an unreadable `trust_profiles` is the new-account
  // default, not a reading — and `buildProjectionCachePolicy` must not cache it
  // as though it were.
  if (trust.degraded === true) markUnreadable("trust");
  const credentials = buildCredentials(profile, trust, stats, reputation, buddyRep);

  // 6b. P159 — the traveller's own shape in the Experience Graph. Reads the
  //     edges CompassGraphEngine already writes; builds no graph of its own.
  //     `null` for every viewer but the owner (the unruled half of P159).
  const experienceGraph = (await buildExperienceGraphProjection(sc, userId, context)) ?? undefined;
  if (experienceGraph?.unreadable === true) markUnreadable("experience_graph");

  // 7. Stamps — BOTH gates, in order (§22):
  //      a) the collection-level tier the owner set on the whole stamp shelf, and
  //      b) the PER-STAMP visibility the owner set on each individual stamp.
  //    (b) was previously dropped on this path, so a stamp the owner marked
  //    private / circle_only was projected to any viewer that cleared (a).
  //    filterUnifiedStamps fails closed on an absent/unknown tier.
  let stamps: StampProjection[] = [];
  if (collectionVisibility.stamps) {
    stamps = filterUnifiedStamps(unified.stamps as UnifiedStamp[], callerCtx)
      .slice(0, 24)
      .map(mapStamp);
  }

  // 8. Featured journey + upcoming plans.
  const journeyPerms: JourneyPermissions = {
    isSelf,
    canSeeTrips: permissions.canSeeTrips,
    canSeeRestricted: isInCircle(callerCtx) || isOnTripTogether(callerCtx),
    // Per-memory gate for the featured journey's memories (same context the
    // standalone `memories` array uses in step 9).
    callerCtx,
    // §14/§24 — the Featured Journey's people context is block-filtered vs viewer.
    viewerId,
  };
  const [featuredJourney, upcomingPlans] = await Promise.all([
    buildFeaturedJourney(sc, userId, journeyPerms).catch(() => null),
    isSelf || ownerVisibility.showUpcomingTrips ? buildUpcomingPlans(sc, userId, context, viewerId ?? null) : [], // the person's switch for their coming trips
  ]);

  // 9. Memories (privacy-guarded per item + collection tier).
  let memories: MemoryProjection[] = [];
  if (collectionVisibility.memories) {
    try {
      const memRead = await loadMemoriesRead(sc, userId);
      if (memRead.readFailed) markUnreadable("memories");
      const guarded = filterMemories(memRead.rows as any[], callerCtx);
      memories = guarded.slice(0, 24).map((m: any) => ({
        id: m.id,
        title: m.title ?? null,
        city: m.city ?? null,
        country: m.country ?? null,
        category: m.category ?? null,
        photoUrl: m.photo_url ?? null,
        earnedAt: m.earned_at ?? null,
        tripId: m.trip_id ?? null,
      }));
    } catch {
      memories = [];
      if (!unreadable.includes("memories")) unreadable.push("memories");
    }
  }

  // 10. Travel identity (Travel DNA).
  const signals = deriveTravelSignals(collectionVisibility.stamps ? unified.stamps as UnifiedStamp[] : [],
    stats.countries, collectionVisibility.stamps ? statsRaw.hiddenGemStamps ?? 0 : 0);
  let travelIdentity: TravelIdentityProjection | undefined;
  try {
    const ti = await buildTravelIdentity(sc, userId, ownerWithheld ? { ...profile, open_to_meet: false } : profile, signals, { isSelf }); // lead ruling P-T1a: Travel DNA never says "Open to meeting travelers" for an invisible owner
    travelIdentity = filterTravelIdentityForViewer(ti, isSelf);
  } catch {
    travelIdentity = undefined;
  }

  // 11. Shared context (viewer relationship only; never for self/public).
  let sharedContext: SharedContextProjection | undefined;
  if (!isSelf && viewerId) {
    const scPerms: SharedContextPermissions = {
      canSeeAvailability: permissions.canSeeAvailability,
      canSeeMutuals: permissions.canSeeMutuals,
      canSeeTrips: permissions.canSeeTrips,
      canMakePlan: permissions.canInviteToTripCrew,
    };
    sharedContext = await buildSharedContext(sc, userId, viewerId, scPerms).catch(() => undefined);
  }

  // 12. Capabilities (server-projected).
  const ownerCaps = buildOwnerCapabilities({
    publicLevel: trust.publicLevel,
    verified: identity.verified,
    buddyVerified: Boolean(profile.buddy_verified_at),
    // The owner's live restriction state (TABLE 14): a restricted owner must
    // not display a chip ("Host trips", "Share crew location", ...) for an
    // action the gates would refuse. The safe trust summary flattens these to
    // messages, so the structured read is threaded here explicitly.
    restrictions: ownerRestrictionsFromState(restrictionState),
  });
  const capabilities: PassportActionCapabilities = {
    owner: ownerCaps,
    actions: buildViewerActions(permissions, ownerCaps),
  };

  const projection: PassportProjection = {
    userId,
    identity,
    travelerState,
    availability,
    intent,
    trust,
    credentials,
    stats,
    stamps,
    featuredJourney: featuredJourney ?? undefined,
    upcomingPlans,
    memories,
    travelIdentity,
    sharedContext,
    ...(experienceGraph ? { experienceGraph } : {}),
    capabilities,
    viewerContext: context,
    // Absent when everything was read. Present only to stop a placeholder being
    // shown as a fact; it never changes what this viewer is allowed to see.
    ...(unreadable.length > 0 ? { unreadable } : {}),
  };
  return projection;
}

// ─────────────────────────────────────────────────────────────────────────────
// §31 cache tiering
//
// §31 splits the aggregate into two cache classes:
//   • STATIC — identity, stamp metadata, travel stats, travel identity, credentials
//     and permitted public journeys/memories/plans change rarely.
//   • DYNAMIC — Availability, current state, Open to Plans, Shared Context, Trust
//     projection and capabilities MUST use short TTLs and "never render stale".
//
// The route sets one Cache-Control max-age (the SHORTEST TTL among the sections
// actually present, so the response as a whole is only cacheable as long as its
// most volatile part) plus an ETag. The per-section `sections` map is returned
// in the body so the CLIENT can tier its own cache — holding identity/stamps for
// an hour while re-fetching availability/state every 30s.
// ─────────────────────────────────────────────────────────────────────────────

/** Static-tier TTL, seconds — identity, stamps, stats, credentials, DNA, journeys. */
export const PASSPORT_STATIC_MAX_AGE = 3600;
/** Dynamic-tier TTL, seconds — availability, state, intent, trust, shared context, capabilities. */
export const PASSPORT_DYNAMIC_MAX_AGE = 30;

/** Which cache tier each §29 aggregate section belongs to (§31). */
const SECTION_TIER: Record<string, number> = {
  // Static
  identity: PASSPORT_STATIC_MAX_AGE,
  stamps: PASSPORT_STATIC_MAX_AGE,
  stats: PASSPORT_STATIC_MAX_AGE,
  credentials: PASSPORT_STATIC_MAX_AGE,
  travelIdentity: PASSPORT_STATIC_MAX_AGE,
  featuredJourney: PASSPORT_STATIC_MAX_AGE,
  memories: PASSPORT_STATIC_MAX_AGE,
  upcomingPlans: PASSPORT_STATIC_MAX_AGE,
  // Dynamic
  travelerState: PASSPORT_DYNAMIC_MAX_AGE,
  availability: PASSPORT_DYNAMIC_MAX_AGE,
  intent: PASSPORT_DYNAMIC_MAX_AGE,
  trust: PASSPORT_DYNAMIC_MAX_AGE,
  sharedContext: PASSPORT_DYNAMIC_MAX_AGE,
  capabilities: PASSPORT_DYNAMIC_MAX_AGE,
};

export interface ProjectionCachePolicy {
  /** Cache-Control max-age for the whole response: the shortest present-section TTL. */
  maxAge: number;
  /** Per-section max-age so the client cache can tier the aggregate (§31). */
  sections: Record<string, number>;
}

/**
 * Derive the §31 cache policy for a built projection. Pure and deterministic:
 * only sections actually PRESENT in the projection contribute, and the overall
 * `maxAge` is the minimum of those — so a public view lacking availability is
 * still bounded by its dynamic traveler-state/trust/capabilities sections, while
 * a restricted card (a relationship state) is treated as fully dynamic.
 */
export function buildProjectionCachePolicy(projection: PassportProjection): ProjectionCachePolicy {
  const sections: Record<string, number> = {};
  for (const [key, ttl] of Object.entries(SECTION_TIER)) {
    if ((projection as any)[key] !== undefined) sections[key] = ttl;
  }
  // A restricted (blocked/unavailable) card carries a relationship-dependent
  // `restricted` marker — never cache it beyond the dynamic horizon.
  if (projection.restricted) sections.restricted = PASSPORT_DYNAMIC_MAX_AGE;
  // A DEGRADED projection must not be cached at the static hour. `stamps` and
  // `stats` are static-tier precisely because a stamp shelf changes rarely —
  // but a shelf that reads empty because the table was unreachable changes the
  // moment the table comes back, and caching it for an hour turns a transient
  // failure into an hour of telling a traveller they have earned nothing.
  // Every unreadable section drops to the dynamic horizon, which pulls the
  // whole response's max-age down with it.
  for (const section of projection.unreadable ?? []) {
    sections[section] = PASSPORT_DYNAMIC_MAX_AGE;
  }
  const ttls = Object.values(sections);
  const maxAge = ttls.length ? Math.min(...ttls) : PASSPORT_DYNAMIC_MAX_AGE;
  return { maxAge, sections };
}

// ─────────────────────────────────────────────────────────────────────────────
// P50 — trust confidence, derived from the trust engine's own evidence measure
//
// Declared HERE, at the foot of the file, rather than beside `TrustProjection`:
// this module is cited by line number from a dozen places in
// docs/architecture/**, and adding seventy lines in the middle of it moves
// every one of them. Function declarations hoist, so `buildTrust` above reads
// this exactly as if it stood there.
// ─────────────────────────────────────────────────────────────────────────────

/** The three measured evidence bands. `null` beside this type means NOT measured. */
export type TrustConfidenceBand = "low" | "medium" | "high";

/**
 * MIRROR of `EARN_CONFIDENCE_WEIGHT` in
 * `services/trust/TrustScoreService.ts` — the decay-weighted evidence at which
 * the trust engine grants a category FULL positive credit. That module owns the
 * number and does not export it, and this lane may not modify
 * `services/trust/**`, so it is mirrored here WITH A DRIFT GUARD:
 * `src/test/passportTrustEvidenceConfidence.test.ts` reads
 * `TrustScoreService.ts` and fails if the two ever disagree. A mirror with a
 * guard is not a second scoring system; a second constant nobody compares is.
 */
export const TRUST_EARN_CONFIDENCE_WEIGHT = 5;

/**
 * P50 — "an 82 with high evidence is not equivalent to an 82 with little".
 *
 * WHAT THIS REPLACED, AND WHY IT HAD TO GO. `confidence` used to be
 *
 *     REMOVED 2026-09-14 — evidence = stamps + trips×2 + (verified ? 3 : 0)
 *     evidence >= 12 ? "high" : evidence >= 4 ? "medium" : "low";
 *
 * — a weighted sum invented in a projection service, over TRAVEL volume, sold
 * as a statement about TRUST. Nothing anywhere ratified 2, 3, 12 or 4; no trust
 * event, cap or score reached it; and a traveller with twenty stamps and zero
 * trust events read `"high"` over a trust score that was entirely the
 * substituted neutral 50. It was the fabricated central number P154 names.
 *
 * WHAT IT IS NOW. The trust engine's OWN measure and nothing else:
 * `trust_profiles.evidence_weight`, written by `measureEvidence`
 * (`TrustScoreService.ts`) as the decay-weighted count of applied/confirmed
 * trust events, read through `getTrustProfileResult`. The band is the engine's
 * own ramp read at its own three structural points — the same
 * complete / partial / empty split `domainTrustBasis` already ships:
 *
 *   high    the ramp is COMPLETE: weight ≥ TRUST_EARN_CONFIDENCE_WEIGHT, the
 *           engine's own point of full positive credit.
 *   medium  the ramp is PARTIAL: some decayed evidence, not yet full credit.
 *   low     MEASURED AND EMPTY: the profile was read and the engine recorded
 *           zero evidence. That is a measurement, not an absence.
 *   null    NOT MEASURED. `trust_profiles` was unreadable, or absent, or is a
 *           pre-2371 row with no `evidence_weight` at all. No band is emitted,
 *           because there is nothing to band. This is the P50 requirement that
 *           absence must never become invented certainty.
 *
 * No numeric cut point is invented here: the only threshold is the engine's,
 * mirrored under a drift guard, and the other two boundaries are zero and
 * "greater than zero".
 *
 * EXPORTED so its test exercises the shipped predicate rather than a copy of
 * it, for the same reason `trustConfidenceBasis` and `domainTrustBasis` are.
 */
export function passportTrustConfidence(
  state: TrustProfileRead["state"],
  evidenceWeight: number | null | undefined,
): TrustConfidenceBand | null {
  // Unreadable and absent are BOTH "not measured" here. They differ in what a
  // consumer should say about them — `confidenceBasis` and `degraded` carry
  // that difference — but neither of them is evidence, so neither may produce
  // a band.
  if (state !== "ok") return null;
  if (evidenceWeight === null || evidenceWeight === undefined) return null;
  const w = Number(evidenceWeight);
  // A non-finite or negative weight is a corrupt measurement, not a weak one.
  if (!Number.isFinite(w) || w < 0) return null;
  if (w >= TRUST_EARN_CONFIDENCE_WEIGHT) return "high";
  return w > 0 ? "medium" : "low";
}

/**
 * Lead rulings D-103 and L3 (2026-10-06; lane C's hunk; verifier F1 on 1a0f6b7219): the relationship an availability
 * window's audience is tested against. Self is self and a trip context is crew, as toWindowViewerRelationship has
 * always said; EVERY other context — following, follower, buddy, event, public — is read from the two RAW follow
 * edges through windowRelationshipFromEdges, the rule the edge-reading surfaces (Telegraph header, Nearby, the Compass
 * traveler list, Telegraph tools) use: mutual admits a `followers` window, owner-follows-viewer a `following` one,
 * viewer-follows-owner alone nothing beyond public. It used to read the edges back out of `relationshipLabel`, whose
 * priority order (friend → pending request → mutual_follow …) hides both edges behind a friendship or a pending
 * request, so a friend who is also a mutual follow was read as public on the label-driven surfaces only. Absent or
 * unread edges are no edge (fail closed); the resolver never carries an edge across a block.
 */
export type WindowFollowEdges = { viewerFollowsOwner?: boolean | null; ownerFollowsViewer?: boolean | null };

export function windowRelationshipFor(context: PassportViewerContext, followEdges: WindowFollowEdges | null | undefined): WindowViewerRelationship {
  if (context === "self" || context === "trip_crew" || context === "trip_host") return toWindowViewerRelationship(context);
  return windowRelationshipFromEdges({
    viewerFollowsOwner: followEdges?.viewerFollowsOwner === true,
    ownerFollowsViewer: followEdges?.ownerFollowsViewer === true,
  });
}

/** The Passport page's second door to an availability window (D-103, verifier F1): an audience the follow edges reach beyond public. */
export function windowAudienceBeyondPublic(context: PassportViewerContext, followEdges: WindowFollowEdges | null | undefined): boolean {
  const relationship = windowRelationshipFor(context, followEdges);
  return relationship === "mutual" || relationship === "followed_by_owner";
}

/** What that second door shows: the explicit window alone — no quick status, no weekly grid (both stay behind canSeeAvailability). */
function explicitWindowOnlyAvailability(w: ActiveAvailabilityWindow): AvailabilityProjection {
  return { openToPlans: true, socialAvailability: w.socialAvailability ?? "open", currentWindow: null, explicitWindow: w, weekly: {}, expiresAt: w.expiresAt };
}

/**
 * Whether the file of one of these memories in the passport of `ownerId` opens for `viewerId`: by the viewer's context, the
 * owner's choice for all memories and the audience of each one, and only while the passport itself is open to them
 * (PassportAudience.ts). A failed read opens nothing: it is an error or a no.
 */
export async function passportShowsMemory(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string,
  memories: Array<Pick<MemoryRow, "status" | "visibility">>,
): Promise<boolean> {
  if ((await passportAudience(sc, ownerId, viewerId)) !== "open") return false;
  const { context, permissions } = await resolvePassportViewerContext(sc, ownerId, viewerId);
  if (permissions.isBlocked || permissions.isUnavailable) return false;
  const caller = toCallerContext(context, permissions);
  if (filterMemories(memories as MemoryRow[], caller).length === 0) return false;
  return (await loadCollectionVisibility(sc, ownerId, caller)).memories;
}

/** Why this viewer gets the short card instead of the passport, or null: an account that is not in use comes before a block, and a block before a passport that is kept to friends or followers. */
function closedReason(permissions: ViewerPermissions, audience: PassportAudience = "open"): "account_unavailable" | "blocked" | "private" | null {
  if (permissions.isUnavailable || audience === "unavailable") return "account_unavailable";
  if (permissions.isBlocked || audience === "blocked") return "blocked";
  return audience === "private" ? "private" : null;
}

import { passportAudience, type PassportAudience } from "./PassportAudience.js"; // at the tail, so that no line above moves
import type { MemoryRow } from "./PassportPrivacyGuard.js"; import { retainedAccessOf } from "../../lib/tripRetainedRecordGuard.js";

/** Who reads what somebody is doing now: the person themselves, or somebody else, who may be unknown. */
interface ActivityReader { readonly isSelf: boolean; readonly viewerId: string | null }

/** Of these events, in their order, those whose own page opens to this reader. None while that cannot be read, and none for a reader who is not known: that page needs a sign-in. */
async function withOpenPage(sc: SupabaseClient, events: any[], viewerId: string | null): Promise<any[]> {
  if (!viewerId) return [];
  const { eventsStillOpenTo } = await import("../../compass/CompassEventAccess.js"); // here, because it loads the event routes
  return (await eventsStillOpenTo(sc, events, viewerId)) ?? [];
}

/**
 * PassportConsumerProjections — §21 (TABLE 22), §33, §8.
 *
 * ONE Passport projection system, many consumers (§33 canonical rule: "Other
 * surfaces request the appropriate Passport projection instead of rebuilding
 * identity, availability, trust and social context independently").
 *
 * Before this module, Compass, Rent-a-Buddy, the Telegraph conversation header
 * and Discovery each read `profiles` / `trust_profiles` directly and
 * re-implemented privacy per surface. This module gives each consumer a
 * server-side VARIANT of the single §29 aggregate:
 *
 * ADOPTION (§35's canonical architecture rule — "other surfaces request the
 * appropriate Passport projection instead of rebuilding identity, availability,
 * trust and social context independently"). Every TABLE 22 consumer now enters
 * through `buildConsumerProjection`, each behind the surface gate that warrants
 * the request (`PassportConsumerAccess`, which is where those gates live once):
 *
 *   Discovery  → routes/discoverySearch.ts  GET /discovery/people/:userId/passport
 *   Compass    → routes/compass.ts          GET /compass/people/:userId/passport
 *   Buddy      → routes/rentABuddy.ts       (buddy card)
 *   Trips      → routes/trips.ts            (crew member card)
 *   Telegraph  → routes/telegraph.ts        GET /telegraph/threads/:threadId/header/:userId
 *   Safety     → routes/safeReturn.ts       GET /me/safe-return/contacts/:userId/passport
 *   Event      → services/passport/EventPassportService.ts (QR share)
 *
 * These are all SINGLE-SUBJECT reads, and deliberately so. `buildPassportProjection`
 * is a per-viewer, per-subject assembler costing ~20 round trips; it backs the card
 * a person opens, never the list they scroll. A ranked list still selects the
 * columns it ranks on — that is ranking input, not an identity payload — and the
 * one identity rule a list DOES publish, the §22 display-name gate, already goes
 * through the same choke point this module's assembler uses (`nameVisibilitySet`).
 * Fanning the aggregate out across a list would not adopt the projection; it would
 * make the surface unusable and tempt the very second identity path §35 forbids.
 *
 *   • It calls the ONE assembler (`buildPassportProjection`) — so blocking /
 *     unavailable propagation (§24), the TABLE 24 location opt-outs, per-plan
 *     and per-memory visibility, and the server-projected capabilities (§30)
 *     all apply UNIFORMLY, computed once.
 *   • It then strips the aggregate to that consumer's TABLE 22 field
 *     allow-list by CONSTRUCTING a fresh, narrow object (never by deleting keys
 *     off the full projection) — a field a variant does not list can never leak,
 *     because it is never copied across.
 *
 * The variants map to the TABLE 22 consumers:
 *   discovery_card → Discovery cards AND Compass person cards (§8 pairs them:
 *                    identity, verification, availability, Open to Plans, current
 *                    intent, permitted trust summary + capabilities, shared
 *                    context). Compass and Discovery share the person-card view.
 *   telegraph      → conversation header (identity + relevant shared context).
 *   buddy          → buddy card identity + Buddy verification + availability +
 *                    reputation summary (services / service-area / completion
 *                    stay buddy-domain and are merged by the route).
 *   trips          → TABLE 22 Trips row: "Identity, relevant trust eligibility,
 *                    languages, travel style, host/guest context". A crew list
 *                    needs to know WHO is on the trip and whether they may host /
 *                    join / use crew location — not their stamps, memories,
 *                    plans, availability or shared context. Strictly a NARROWING
 *                    of the aggregate the trip_crew / trip_host viewer contexts
 *                    already resolve to (see `toTripsProjection`).
 *   event          → the temporary/event Passport share (§25/§31, TABLE 31
 *                    Phase 8). The §25 QR family's minimal shape — photo, FIRST
 *                    name, @handle, verification, permitted home country, what
 *                    they are up for, Follow/Connect — plus the broad city when
 *                    the owner is genuinely at an event. Reached only through
 *                    EventPassportService, which adds the bounded TTL,
 *                    revocation and co-attendance checks around it.
 *   safety         → restricted, purpose-specific context only.
 *
 * THERE IS DELIBERATELY NO `map` VARIANT — and this is the one TABLE 22 row that
 * is NOT a Passport projection. Recorded here so it is a decision, not a hole:
 *
 *   1. Its unit is not a person. TABLE 22's Map row reads "aggregate or
 *      permission-appropriate presence only", and §23 spells out what that
 *      means: "the map should show '18 travelers active around this area'
 *      rather than a field of identifiable stranger avatars". §37 lists a public
 *      real-time people tracker as an explicit non-goal. Every variant above is
 *      "one person, as seen by one viewer"; the Map's default answer is an area.
 *   2. Its gate is location, not relationship. Who appears on the map is decided
 *      by `location_preferences` (location_mode / sharing_paused /
 *      discovery_visibility), `user_privacy_settings.allow_location_sharing` and
 *      position freshness — none of which the §29 aggregate reads, and none of
 *      which it should start reading.
 *   3. Its payload is a coordinate. A map object carries a coarsened lat/lng and
 *      the §23 precision rung it sits on. Putting a coordinate inside the
 *      Passport aggregate would walk straight into §34's "not a raw exact-
 *      location screen"; the aggregate's location vocabulary stops at a city.
 *   4. It is viewer-INDEPENDENT by construction. `lib/mapTravelers` caches
 *      candidates per viewport for 20 s across all viewers and applies only
 *      self/block filtering per request. `buildPassportProjection` resolves a
 *      relationship, permissions and name visibility PER VIEWER, so it cannot
 *      back a shared cache — and per candidate it would cost ~20 round trips
 *      against a scan of up to 250.
 *
 * The Map's projection therefore already exists, and elsewhere on purpose:
 * `lib/mapProjection.ts` (`projectTraveler` + `mayRenderIdentity`, which STRIPS
 * name and avatar whenever the privacy rung does not permit identity) over
 * `lib/mapTravelers.ts`. That is stricter than any variant here would be. What
 * the Map does share with §21 is the one rule that must never fork — the §22
 * display-name gate — and it shares it through the same `nameVisibilitySet`
 * choke point the assembler uses. If the Map ever grows a per-person pin-tap
 * card, THAT card is a `discovery_card` request for that user id, not a new
 * variant: the pin stays presence, the card is the person.
 *
 * §8 (Open to Plans and Intent): the discovery_card variant's `intent` is the
 * traveler's EXPLICIT current intent, read from the §8 availability-window
 * domain (`OpenToPlansService`, explicit-only, expiry re-evaluated on read) —
 * not a generic long-term interest list. `explicitIntentBoost` /
 * `genericInterestWeight` give Compass a documented, bounded weight that ranks
 * explicit current intent ABOVE generic interests, and — because the boost is
 * zero unless an explicit window is active — ordering changes ONLY when an
 * explicit window exists.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildPassportProjection,
  buildPassportListIdentity,
  resolvePassportViewerContext,
  windowRelationshipFor, type WindowFollowEdges,
  type BuildProjectionOptions,
  type PassportProjection,
  type PassportViewerContext,
  type PassportPositiveCapabilities,
  type PassportViewerActions,
  type TravelStats,
  type TravelerStateKind,
  type DomainTrustBasis,
} from "./PassportProjectionService.js";
import type { SharedContextProjection } from "./SharedContextService.js";
import type { TravelDimension } from "./PassportTravelIdentityService.js";
import {
  getActiveWindows,
  projectPublicWindows,
  effectiveExpiry,
  type AvailabilityWindow,
  type ViewerRelationship,
} from "./OpenToPlansService.js";
// The canonical universal display-name CHOKE POINT. Imported directly rather
// than reached through the assembler because buildMapPresenceProjections
// (bottom of this file) must not touch the assembler at all — see its header.
// `presentedName` rather than a local `display_name ?? name`: this module is
// inside services/passport/, where passportProjectionNameVisibility.test.ts
// forbids reading either column off an unsanitized row. That guard exists
// because `buildIdentity` once returned `display_name ?? name` to every viewer
// including anonymous ones, and it caught this function doing the same thing.
import { nameVisibilitySet, presentedName } from "../../lib/publicIdentity.js"; import { ownerAvailabilityWithheld } from "../telegraph/availabilityInvisibility.js"; // lead ruling P-T1

// ─────────────────────────────────────────────────────────────────────────────
// Variant kinds
// ─────────────────────────────────────────────────────────────────────────────

export type PassportConsumerVariant =
  | "discovery_card"
  | "telegraph"
  | "buddy"
  | "trips"
  | "event"
  | "safety";

type SocialAvailability = "open" | "maybe" | "crew_only" | "following_only" | "not_open";

// ─────────────────────────────────────────────────────────────────────────────
// Variant shapes (each lists ONLY the fields that consumer may receive)
// ─────────────────────────────────────────────────────────────────────────────

/** Discovery + Compass person card (TABLE 22 union of the two rows). */
export interface DiscoveryCardIdentity {
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified: boolean;
  verificationLevel: string | null;
  /** Coarse home country only — never home base (§22/§23). */
  homeCountry: string | null;
  isOfficial: boolean;
}

export interface DiscoveryCardTravelerState {
  state: TravelerStateKind;
  label: string;
  /** Broad city context only — already location-gated by the assembler (§5/§23). */
  city: string | null;
  expiresAt: string | null;
}

export interface DiscoveryCardAvailability {
  openToPlans: boolean;
  socialAvailability: SocialAvailability;
  currentWindow: { status: string; expiresAt: string | null } | null;
  expiresAt: string | null;
}

export interface DiscoveryCardIntent {
  /** Explicit current intent (§8) or, when no window is active, generic tags. */
  current: string[];
  ttlExpiresAt: string | null;
  source: "explicit" | "inferred";
  /** True when `current` came from an ACTIVE explicit availability window (§8). */
  explicit: boolean;
}

export interface DiscoveryCardTrust {
  label: string;
  publicLevel: string;
  confidence: "low" | "medium" | "high" | null;  // null = NOT measured (P50)
  strengths: string[];
}

export interface DiscoveryCardProjection {
  variant: "discovery_card";
  userId: string;
  viewerContext: PassportViewerContext;
  identity: DiscoveryCardIdentity;
  travelerState?: DiscoveryCardTravelerState;
  availability?: DiscoveryCardAvailability;
  intent?: DiscoveryCardIntent;
  trust?: DiscoveryCardTrust;
  /** Trust capabilities (Compass) + per-viewer action eligibility (§30). */
  capabilities: { owner: PassportPositiveCapabilities; actions: PassportViewerActions };
  stats: TravelStats;
  sharedContext?: SharedContextProjection;
  /** True whenever an active explicit availability window backs `intent` (§8). */
  hasExplicitWindow: boolean;
  restricted?: { reason: string };
}

/** Telegraph conversation header (TABLE 22: identity + relevant shared context). */
export interface TelegraphHeaderIdentity {
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified: boolean;
}

export interface TelegraphHeaderProjection {
  variant: "telegraph";
  userId: string;
  viewerContext: PassportViewerContext;
  identity: TelegraphHeaderIdentity;
  sharedContext?: SharedContextProjection;
  /** Server-projected header actions (§30) — never re-derived on the client. */
  actions: Pick<PassportViewerActions, "can_message" | "can_make_plan" | "can_follow">;
  restricted?: { reason: string };
}

/** Buddy card identity + verification + availability + reputation summary. */
export interface BuddyProjectionIdentity {
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified: boolean;
  verificationLevel: string | null;
}

export interface BuddyProjection {
  variant: "buddy";
  userId: string;
  viewerContext: PassportViewerContext;
  identity: BuddyProjectionIdentity;
  /** Reputation summary — label/level only, never a numeric score to a viewer. */
  trust?: DiscoveryCardTrust;
  credentials: Array<{ key: string; label: string; detail: string | null; tier: "verified" | "positive" }>;
  availability?: DiscoveryCardAvailability;
  stats: TravelStats;
  capabilities: { owner: PassportPositiveCapabilities; actions: PassportViewerActions };
  restricted?: { reason: string };
}

/** Trips crew/host card identity (TABLE 22 Trips row). */
export interface TripsProjectionIdentity {
  userId: string;
  name: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified: boolean;
  verificationLevel: string | null;
  isOfficial: boolean;
}

/**
 * "Relevant trust ELIGIBILITY" (TABLE 22 Trips row) — the four TABLE 14 owner
 * capabilities a Trip surface actually acts on. Server-projected (§30): a Trips
 * client renders these flags and never re-derives "if trust > 60 …".
 */
export interface TripsTrustEligibility {
  canJoinPublicTrip: boolean;
  canHostTrip: boolean;
  canCreateLargePlan: boolean;
  canUseCrewLocation: boolean;
}

/** Whether the OWNER is the host or a crew member of the trip they share with the viewer. */
export type TripsHostGuestContext = "host" | "crew" | "none";

/**
 * TABLE 22 Trips variant. Deliberately carries NO stamps, memories, plans,
 * availability, intent, shared context, numeric trust score, cover image, home
 * base or home country — a crew list has no use for any of them.
 */
export interface TripsProjection {
  variant: "trips";
  userId: string;
  viewerContext: PassportViewerContext;
  identity: TripsProjectionIdentity;
  /** Trip-relevant owner capabilities (§30), never a score. */
  eligibility: TripsTrustEligibility;
  /**
   * TABLE 12 trip-domain presentations ONLY (trip_guest / trip_host) — a
   * qualitative word each, never the 0-100 score (§9/§34 "not a leaderboard").
   */
  /**
   * TABLE 12 domain words. `basis` travels WITH the word on purpose: this is
   * the only consumer that receives `presentation` at all, and a word whose
   * evidence is a neutral substitution must not arrive looking like a
   * measurement (§10). See `domainTrustBasis`.
   */
  trustDomains: Array<{ key: string; domain: string; presentation: string; applicable: boolean; basis: DomainTrustBasis }>;
  /** Languages the owner permitted into the aggregate's travel identity (§19). */
  languages: string[];
  /** Travel-style axes only (pace / planning / social / group style) (TABLE 20). */
  travelStyle: Array<{ key: string; label: string; value: string }>;
  /** Host/guest context, derived from the ALREADY-resolved viewer context. */
  hostGuestContext: TripsHostGuestContext;
  /** Per-viewer trip actions (§30). */
  actions: Pick<PassportViewerActions, "can_message" | "can_invite_trip" | "can_make_plan">;
  restricted?: { reason: string };
}

/**
 * Temporary/event Passport identity (§25). Deliberately the QR family's shape:
 * "photo, first name, @handle, verification, permitted home country/interests".
 * FIRST NAME ONLY — the family name is never projected into an event share.
 */
export interface EventPassportIdentity {
  userId: string;
  firstName: string | null;
  handle: string | null;
  avatarUrl: string | null;
  verified: boolean;
  verificationLevel: string | null;
  /** Already TABLE 24-gated by the assembler; null when not permitted. */
  homeCountry: string | null;
}

/**
 * The `event` variant — the projection behind a temporary event Passport share
 * (§25 / §31 / TABLE 31 Phase 8).
 *
 * TWO properties this shape exists to guarantee:
 *
 *   • It exposes ONLY what an event context warrants: who you are, whether you
 *     are verified, whether you are at this event (broad city, never a
 *     coordinate — §23/TABLE 25), what you are currently up for, and
 *     Follow/Connect. No stamps, journeys, memories, plans, trust words, trust
 *     score, availability grid, capabilities block or shared context.
 *
 *   • It NEVER WIDENS. Every value is copied from the aggregate the ordinary
 *     resolver already built for THIS viewer — the share does not elevate the
 *     viewer's relationship, it only makes a narrow, expiring, revocable view
 *     reachable (§25 "Scanning a QR never bypasses privacy policy").
 */
export interface EventPassportProjection {
  variant: "event";
  userId: string;
  viewerContext: PassportViewerContext;
  identity: EventPassportIdentity;
  /**
   * Broad city ONLY, and only while the owner's own projection says they are
   * at an event right now. Null otherwise — never a coordinate, never a venue.
   */
  atEventCity: string | null;
  /** Current intent (§8) the aggregate already permitted this viewer to see. */
  intents: string[];
  /** §25 "Follow/Connect" — server-projected (§30), never re-derived. */
  actions: Pick<PassportViewerActions, "can_follow" | "can_message">;
  restricted?: { reason: string };
}

/** Safety: restricted, purpose-specific context only (TABLE 22). */
export interface SafetyProjection {
  variant: "safety";
  userId: string;
  viewerContext: PassportViewerContext;
  handle: string | null;
  verified: boolean;
  /** Safety propagation (§24): whether this relationship is blocked/unavailable. */
  blocked: boolean;
  restricted?: { reason: string };
}

// ─────────────────────────────────────────────────────────────────────────────
// §8 — explicit-intent weighting (pure, documented, bounded)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A shared EXPLICIT current intent is worth this many points. Chosen strictly
 * greater than GENERIC_WEIGHT_PER_MATCH so one explicit-intent match always
 * outweighs one generic-interest match (§8: "weight explicit current intent
 * more heavily than generic interests").
 */
export const INTENT_WEIGHT_PER_MATCH = 12;
/** Explicit-intent contribution is capped so it can never dominate the score. */
export const MAX_INTENT_WEIGHT = 36;
/** A shared generic (long-term) interest is worth this many points. */
export const GENERIC_WEIGHT_PER_MATCH = 4;
/** Generic-interest contribution cap. */
export const MAX_GENERIC_WEIGHT = 16;

function normSet(list: readonly string[]): Set<string> {
  return new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean));
}

/** Case-insensitive overlap count between two string lists. */
export function sharedCount(a: readonly string[], b: readonly string[]): number {
  const sb = normSet(b);
  let n = 0;
  for (const x of normSet(a)) if (sb.has(x)) n++;
  return n;
}

/**
 * Case-insensitive overlap LABELS between two string lists, taken (and
 * de-duplicated) from `b` so the returned casing is the owner's canonical form.
 * `sharedItems(a, b).length === sharedCount(a, b)`.
 */
export function sharedItems(a: readonly string[], b: readonly string[]): string[] {
  const sa = normSet(a);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of b) {
    const key = String(raw).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (sa.has(key)) out.push(String(raw).trim());
  }
  return out;
}

/**
 * Bounded weight for EXPLICIT current-intent overlap. Returns 0 unless an
 * explicit window is active, so applying this boost changes ordering ONLY when
 * an explicit availability window exists (§8).
 */
export function explicitIntentBoost(sharedExplicitIntents: number, hasExplicitWindow: boolean): number {
  if (!hasExplicitWindow || sharedExplicitIntents <= 0) return 0;
  return Math.min(MAX_INTENT_WEIGHT, sharedExplicitIntents * INTENT_WEIGHT_PER_MATCH);
}

/** Bounded weight for generic (long-term) interest overlap. */
export function genericInterestWeight(sharedInterests: number): number {
  if (sharedInterests <= 0) return 0;
  return Math.min(MAX_GENERIC_WEIGHT, sharedInterests * GENERIC_WEIGHT_PER_MATCH);
}

// ─────────────────────────────────────────────────────────────────────────────
// Explicit-intent read (§8: OpenToPlansService, explicit-only, expiry-on-read)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map a TABLE-5 viewer context onto the window visibility relationship set —
 * through PassportProjectionService.windowRelationshipFor, the ONE rule every
 * window surface uses (lead rulings D-103 and L3, 2026-10-06; verifier F2 on
 * dc0107eda5). A `followers` window admits a MUTUAL follow, a `following` window
 * the people the owner follows; both are read from the two
 * RAW follow edges (verifier F1 on 1a0f6b7219: no longer the label, which hides
 * both edges behind a friendship). With no edges there is no known edge, so it
 * reads as public — narrower, never wider. This used to return the legacy `follower` / `following` labels,
 * which no visibility admits since D-103, so these surfaces admitted NOBODY to
 * a followers or following window, the mutual follow included.
 */
export function viewerContextToWindowRelationship(context: PassportViewerContext, followEdges?: WindowFollowEdges | null): ViewerRelationship {
  return windowRelationshipFor(context, followEdges);
}

/**
 * The traveler's ACTIVE explicit availability windows the viewer may see (§7/§8/
 * §31). Self reads all active windows; anyone else gets only explicit,
 * non-expired windows whose visibility admits them (`projectPublicWindows`
 * already enforces §7 + §31). Never throws — a degraded read yields no windows.
 */
async function loadVisibleActiveWindows(
  sc: SupabaseClient,
  ownerId: string,
  context: PassportViewerContext,
  nowMs: number,
  followEdges?: WindowFollowEdges | null,
): Promise<AvailabilityWindow[]> {
  try {
    if (context === "self") {
      return await getActiveWindows(sc, ownerId, nowMs);
    }
    const rel = viewerContextToWindowRelationship(context, followEdges);
    const windows = await projectPublicWindows(sc, ownerId, rel, nowMs);
    // projectPublicWindows applies visibility + non-expiry; also require the
    // window to have actually started (active), matching getActiveWindows.
    if (await ownerAvailabilityWithheld(ownerId, sc)) return []; return windows.filter((w) => Date.parse(w.startAt) <= nowMs); // lead ruling P-T1: an invisible owner's windows reach no other viewer
  } catch {
    return [];
  }
}

/** Explicit current-intent read (§8): the intents a viewer may see + whether an
 *  active, open-to-plans explicit window backs them. `hasActiveWindow` gates the
 *  §8 weighting so ordering changes ONLY when an explicit window exists. */
export interface ExplicitIntentRead {
  intents: string[];
  ttlExpiresAt: string | null;
  hasActiveWindow: boolean;
}

/**
 * Read `ownerId`'s EXPLICIT current intent as visible to `context` (§7/§8/§31).
 * Reuses the same visibility-scoped, expiry-on-read window projection the
 * discovery_card variant uses, so a consumer weighting on explicit intent reads
 * exactly what that consumer would display. Never throws.
 */
export async function readVisibleExplicitIntent(
  sc: SupabaseClient,
  ownerId: string,
  context: PassportViewerContext,
  nowMs: number = Date.now(),
  /** The two RAW follow edges (viewer → owner, owner → viewer) D-103 reads; absent = no edge. */
  followEdges?: WindowFollowEdges | null,
): Promise<ExplicitIntentRead> {
  const windows = await loadVisibleActiveWindows(sc, ownerId, context, nowMs, followEdges);
  const openWindows = windows.filter((w) => w.openToPlans);
  const { intents, ttlExpiresAt } = intentFromWindows(windows);
  return { intents, ttlExpiresAt, hasActiveWindow: openWindows.length > 0 };
}

/** Union of intents across active windows, and the soonest expiry among them. */
function intentFromWindows(windows: AvailabilityWindow[]): { intents: string[]; ttlExpiresAt: string | null } {
  const seen = new Set<string>();
  const intents: string[] = [];
  let soonest = Number.POSITIVE_INFINITY;
  let soonestIso: string | null = null;
  for (const w of windows) {
    if (!w.openToPlans) continue; // §8: intent is a "want social invitations" signal
    for (const i of w.intents) {
      const key = String(i);
      if (!seen.has(key)) {
        seen.add(key);
        intents.push(key);
      }
    }
    const exp = effectiveExpiry(w);
    if (Number.isFinite(exp) && exp < soonest) {
      soonest = exp;
      soonestIso = new Date(exp).toISOString();
    }
  }
  return { intents: intents.slice(0, 8), ttlExpiresAt: soonestIso };
}

// ─────────────────────────────────────────────────────────────────────────────
// Variant builders (fresh objects — never spread the full projection)
// ─────────────────────────────────────────────────────────────────────────────

function toDiscoveryCard(
  full: PassportProjection,
  windowIntent: { intents: string[]; ttlExpiresAt: string | null } | null,
): DiscoveryCardProjection {
  const card: DiscoveryCardProjection = {
    variant: "discovery_card",
    userId: full.userId,
    viewerContext: full.viewerContext,
    identity: {
      userId: full.identity.userId,
      name: full.identity.name,
      handle: full.identity.handle,
      avatarUrl: full.identity.avatarUrl,
      verified: full.identity.verified,
      verificationLevel: full.identity.verificationLevel,
      homeCountry: full.identity.homeCountry, // home base deliberately omitted
      isOfficial: full.identity.isOfficial,
    },
    capabilities: { owner: full.capabilities.owner, actions: full.capabilities.actions },
    stats: full.stats,
    hasExplicitWindow: false,
  };

  if (full.restricted) {
    card.restricted = full.restricted;
    return card; // a restricted card carries identity + capabilities only
  }

  if (full.travelerState) {
    card.travelerState = {
      state: full.travelerState.state,
      label: full.travelerState.label,
      city: full.travelerState.city,
      expiresAt: full.travelerState.expiresAt,
    };
  }
  if (full.availability) {
    card.availability = {
      openToPlans: full.availability.openToPlans,
      socialAvailability: full.availability.socialAvailability,
      currentWindow: full.availability.currentWindow,
      expiresAt: full.availability.expiresAt,
      // weekly grid deliberately omitted from a person card
    };
  }

  // §8: explicit current intent wins over the assembler's generic tag intent.
  if (windowIntent && windowIntent.intents.length > 0) {
    card.intent = {
      current: windowIntent.intents,
      ttlExpiresAt: windowIntent.ttlExpiresAt,
      source: "explicit",
      explicit: true,
    };
    card.hasExplicitWindow = true;
  } else if (full.intent) {
    card.intent = {
      current: full.intent.current,
      ttlExpiresAt: full.intent.ttlExpiresAt,
      source: full.intent.source,
      explicit: false,
    };
  }

  if (full.trust) {
    card.trust = {
      label: full.trust.label,
      publicLevel: full.trust.publicLevel,
      confidence: full.trust.confidence,
      strengths: full.trust.strengths,
      // numeric score deliberately omitted from a person card (§9)
    };
  }
  if (full.sharedContext) card.sharedContext = full.sharedContext;
  return card;
}

function toTelegraphHeader(full: PassportProjection): TelegraphHeaderProjection {
  const header: TelegraphHeaderProjection = {
    variant: "telegraph",
    userId: full.userId,
    viewerContext: full.viewerContext,
    identity: {
      userId: full.identity.userId,
      name: full.identity.name,
      handle: full.identity.handle,
      avatarUrl: full.identity.avatarUrl,
      verified: full.identity.verified,
    },
    actions: {
      can_message: full.capabilities.actions.can_message,
      can_make_plan: full.capabilities.actions.can_make_plan,
      can_follow: full.capabilities.actions.can_follow,
    },
  };
  if (full.restricted) header.restricted = full.restricted;
  // Shared context only for a permitted, non-restricted relationship.
  if (!full.restricted && full.sharedContext) header.sharedContext = full.sharedContext;
  return header;
}

function toBuddyProjection(full: PassportProjection): BuddyProjection {
  const buddy: BuddyProjection = {
    variant: "buddy",
    userId: full.userId,
    viewerContext: full.viewerContext,
    identity: {
      userId: full.identity.userId,
      name: full.identity.name,
      handle: full.identity.handle,
      avatarUrl: full.identity.avatarUrl,
      verified: full.identity.verified,
      verificationLevel: full.identity.verificationLevel,
    },
    credentials: full.credentials.map((c) => ({ key: c.key, label: c.label, detail: c.detail, tier: c.tier })),
    stats: full.stats,
    capabilities: { owner: full.capabilities.owner, actions: full.capabilities.actions },
  };
  if (full.restricted) {
    buddy.restricted = full.restricted;
    buddy.credentials = [];
    return buddy;
  }
  if (full.trust) {
    buddy.trust = {
      label: full.trust.label,
      publicLevel: full.trust.publicLevel,
      confidence: full.trust.confidence,
      strengths: full.trust.strengths,
    };
  }
  if (full.availability) {
    buddy.availability = {
      openToPlans: full.availability.openToPlans,
      socialAvailability: full.availability.socialAvailability,
      currentWindow: full.availability.currentWindow,
      expiresAt: full.availability.expiresAt,
    };
  }
  return buddy;
}

/** TABLE 12 domains a Trip surface may show — the two trip-role domains only. */
const TRIPS_TRUST_DOMAIN_KEYS = new Set(["trip_guest", "trip_host"]);

/**
 * Travel-identity axes the Trips row warrants. `languages` is pulled out
 * separately; the rest are the "travel style" axes a crew list uses to know who
 * it is travelling with. Interests, spend style, discovery, energy and rhythm
 * are deliberately absent — they are Discovery/Compass signals, not trip ones.
 */
const TRIPS_TRAVEL_STYLE_KEYS = ["travel_pace", "planning", "social", "group_style"] as const;

/** Split the (already viewer-filtered) travel-identity dimensions into the two slices. */
function tripsTravelIdentity(dimensions: readonly TravelDimension[] | undefined): {
  languages: string[];
  travelStyle: Array<{ key: string; label: string; value: string }>;
} {
  const dims = dimensions ?? [];
  // The languages dimension is a VALUE LIST: `value` is the owner's spoken
  // languages joined with ", ", and `inferred` is true exactly when the list was
  // empty (the axis then reads "Not set"). Split the same rendered list the
  // aggregate already exposes to this viewer — an inferred/absent axis yields
  // [] rather than a fabricated "Not set" entry.
  const languagesDim = dims.find((d) => d.key === "languages");
  const languages =
    languagesDim && !languagesDim.inferred
      ? languagesDim.value.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
      : [];
  const travelStyle: Array<{ key: string; label: string; value: string }> = [];
  for (const key of TRIPS_TRAVEL_STYLE_KEYS) {
    const d = dims.find((x) => x.key === key);
    if (d) travelStyle.push({ key: d.key, label: d.label, value: d.value });
  }
  return { languages, travelStyle };
}

/**
 * TABLE 22 Trips variant. A pure NARROWING: every field is copied from the full
 * aggregate the assembler already produced for THIS viewer, so a Trips consumer
 * can only ever see less than the full projection would have shown it — the
 * `hostGuestContext` is read off the resolved viewer context rather than
 * re-queried, so it cannot assert a trip relationship the resolver did not.
 */
function toTripsProjection(full: PassportProjection): TripsProjection {
  const hostGuestContext: TripsHostGuestContext =
    full.viewerContext === "trip_host" ? "host" : full.viewerContext === "trip_crew" ? "crew" : "none";

  const trips: TripsProjection = {
    variant: "trips",
    userId: full.userId,
    viewerContext: full.viewerContext,
    identity: {
      userId: full.identity.userId,
      name: full.identity.name,
      handle: full.identity.handle,
      avatarUrl: full.identity.avatarUrl,
      verified: full.identity.verified,
      verificationLevel: full.identity.verificationLevel,
      isOfficial: full.identity.isOfficial,
      // homeCountry / homeBase / coverUrl deliberately omitted — a crew list
      // is not a place to re-publish TABLE 24 user-controlled location fields.
    },
    eligibility: {
      canJoinPublicTrip: full.capabilities.owner.canJoinPublicTrip,
      canHostTrip: full.capabilities.owner.canHostTrip,
      canCreateLargePlan: full.capabilities.owner.canCreateLargePlan,
      canUseCrewLocation: full.capabilities.owner.canUseCrewLocation,
    },
    trustDomains: [],
    languages: [],
    travelStyle: [],
    hostGuestContext,
    actions: {
      can_message: full.capabilities.actions.can_message,
      can_invite_trip: full.capabilities.actions.can_invite_trip,
      can_make_plan: full.capabilities.actions.can_make_plan,
    },
  };

  if (full.restricted) {
    trips.restricted = full.restricted;
    // A blocked / unavailable relationship keeps identity + server-projected
    // action flags only; no trust words, languages or travel style.
    return trips;
  }

  if (full.trust) {
    trips.trustDomains = full.trust.domains
      .filter((d) => TRIPS_TRUST_DOMAIN_KEYS.has(d.key))
      .map((d) => ({ key: d.key, domain: d.domain, presentation: d.presentation, applicable: d.applicable, basis: d.basis }));
  }
  const { languages, travelStyle } = tripsTravelIdentity(full.travelIdentity?.dimensions);
  trips.languages = languages;
  trips.travelStyle = travelStyle;
  return trips;
}

/**
 * First name only (§25). Never returns anything beyond the first whitespace-
 * separated token of the display name the aggregate already permitted.
 */
export function firstNameOnly(name: string | null): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.split(/\s+/)[0] ?? null;
}

/**
 * The `event` variant. A pure NARROWING of `full`: no field is read from
 * anywhere but the aggregate the ordinary resolver produced for this viewer.
 */
function toEventPassport(full: PassportProjection): EventPassportProjection {
  const ev: EventPassportProjection = {
    variant: "event",
    userId: full.userId,
    viewerContext: full.viewerContext,
    identity: {
      userId: full.identity.userId,
      firstName: firstNameOnly(full.identity.name),
      handle: full.identity.handle,
      avatarUrl: full.identity.avatarUrl,
      verified: full.identity.verified,
      verificationLevel: full.identity.verificationLevel,
      homeCountry: full.identity.homeCountry,
    },
    atEventCity: null,
    intents: [],
    actions: {
      can_follow: full.capabilities.actions.can_follow,
      can_message: full.capabilities.actions.can_message,
    },
  };

  if (full.restricted) {
    ev.restricted = full.restricted;
    // A blocked / unavailable relationship gets identity + action flags only —
    // the assembler has already blanked homeCountry on the restricted card.
    return ev;
  }

  // §5/§23: broad event city, and only while the owner is genuinely at an event.
  if (full.travelerState && full.travelerState.state === "at_event") {
    ev.atEventCity = full.travelerState.city;
  }
  if (full.intent && Array.isArray(full.intent.current)) {
    ev.intents = full.intent.current.slice(0, 6);
  }
  return ev;
}

function toSafetyProjection(full: PassportProjection): SafetyProjection {
  const safety: SafetyProjection = {
    variant: "safety",
    userId: full.userId,
    viewerContext: full.viewerContext,
    handle: full.identity.handle,
    verified: full.identity.verified,
    blocked: Boolean(full.restricted),
  };
  if (full.restricted) safety.restricted = full.restricted;
  return safety;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export interface ConsumerProjectionOptions extends BuildProjectionOptions {
  /** Injectable clock (tests) for window expiry evaluation. */
  nowMs?: number;
}

export type ConsumerProjectionFor<V extends PassportConsumerVariant> =
  V extends "discovery_card" ? DiscoveryCardProjection :
  V extends "telegraph" ? TelegraphHeaderProjection :
  V extends "buddy" ? BuddyProjection :
  V extends "trips" ? TripsProjection :
  V extends "event" ? EventPassportProjection :
  V extends "safety" ? SafetyProjection :
  never;

/** A list row omits denied subjects. Only a full card can carry a restricted preview. */
type TravelerListCard = {
  identity: Pick<PassportProjection["identity"], "name" | "handle" | "avatarUrl" | "verified">;
  restricted?: never;
};

export function buildConsumerProjection(
  sc: SupabaseClient,
  variant: "discovery_card",
  ownerId: string,
  viewerId: string | null,
  opts: ConsumerProjectionOptions,
  mode: "identityOnly",
): Promise<TravelerListCard | null>;
/**
 * Build the consumer VARIANT of `ownerId`'s Passport as seen by `viewerId`
 * (null = public / unauthenticated). Returns null only when the owner has no
 * Passport at all (the assembler returned null); a blocked / unavailable viewer
 * still receives the variant's minimal restricted shape, never null.
 *
 * All privacy is applied by the single assembler; this function only narrows
 * the result to the consumer's TABLE 22 allow-list, and — for the
 * discovery_card variant — enriches `intent` from the §8 explicit-window domain.
 */
export function buildConsumerProjection<V extends PassportConsumerVariant>(
  sc: SupabaseClient,
  variant: V,
  ownerId: string,
  viewerId: string | null,
  opts?: ConsumerProjectionOptions,
): Promise<ConsumerProjectionFor<V> | null>;
export async function buildConsumerProjection<V extends PassportConsumerVariant>(
  sc: SupabaseClient,
  variant: V,
  ownerId: string,
  viewerId: string | null,
  opts: ConsumerProjectionOptions = {},
  mode?: "identityOnly",
): Promise<ConsumerProjectionFor<V> | TravelerListCard | null> {
  if (variant === "discovery_card" && mode === "identityOnly") {
    return buildPassportListIdentity(sc, ownerId, viewerId, opts);
  }

  // D-103 (verifier F2): the window audience is read from the follow edges the relationship engine resolved for
  // THIS projection — captured from the resolver it already runs, so no second read and no second answer.
  let followEdges: WindowFollowEdges | null = null; // verifier F1 on 1a0f6b7219: the raw edges, not the label
  const resolver = opts.resolveViewerContext ?? resolvePassportViewerContext;
  const full = await buildPassportProjection(sc, ownerId, viewerId, {
    ...opts,
    resolveViewerContext: async (c, o, v) => { const r = await resolver(c, o, v); followEdges = { viewerFollowsOwner: r.permissions.viewerFollowsOwner, ownerFollowsViewer: r.permissions.ownerFollowsViewer }; return r; },
  });
  if (!full) return null;

  if (variant === "discovery_card") {
    let windowIntent: { intents: string[]; ttlExpiresAt: string | null } | null = null;
    if (!full.restricted) {
      const windows = await loadVisibleActiveWindows(sc, ownerId, full.viewerContext, opts.nowMs ?? Date.now(), followEdges);
      windowIntent = intentFromWindows(windows);
    }
    return toDiscoveryCard(full, windowIntent) as ConsumerProjectionFor<V>;
  }
  if (variant === "telegraph") return toTelegraphHeader(full) as ConsumerProjectionFor<V>;
  if (variant === "buddy") return toBuddyProjection(full) as ConsumerProjectionFor<V>;
  if (variant === "trips") return toTripsProjection(full) as ConsumerProjectionFor<V>;
  if (variant === "event") return toEventPassport(full) as ConsumerProjectionFor<V>;
  return toSafetyProjection(full) as ConsumerProjectionFor<V>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Map presence (spec §21 "Map — aggregate or permission-appropriate presence
// only"; §35 "other surfaces request the appropriate Passport projection
// instead of rebuilding identity")
//
// WHY THIS IS NOT A SEVENTH `PassportConsumerVariant`
// ---------------------------------------------------
// It was the obvious move and it is the wrong one. Every variant above is
// reached through `buildConsumerProjection`, which NARROWS a full per-user
// assembly: `buildPassportProjection` performs ~21 table reads, and
// `resolvePassportViewerContext` runs the interaction-permissions engine for
// roughly 13 more PER TARGET. The live map is a bulk, polling surface — up to
// `MAX_RESULTS` (100) travelers per response, polled every 45 s by every open
// client. One per-user call per traveler is ~3,400 reads per poll per viewer.
//
// Putting `"map"` in that union would not just be slow; it would ADVERTISE the
// per-user path to the next person who wires a map feature. So the map's access
// to the Passport is batch-only BY CONSTRUCTION: this function, and no variant.
// `passportMapPresence.test.ts` asserts the union still has no "map" member, so
// the constraint is enforced rather than explained.
//
// WHAT THIS OWNS, AND WHAT IT DELIBERATELY DOES NOT
// -------------------------------------------------
// It owns IDENTITY: the four fields a map pin shows about a person, and the two
// privacy rules that govern them. It does NOT own eligibility (who may appear on
// the map at all), position coarsening, freshness, or blocking — those are
// `lib/mapTravelers`' own contract and stay there. This function is given rows
// that have ALREADY passed that gate and answers only "how is this person named
// and pictured".
//
// COST: ONE table read for N owners, and it is not a new one — it is the
// `nameVisibilitySet` call the caller was already making. Moving the rule here
// costs nothing and changes no output; `passportMapPresence.test.ts` pins the
// read count at 1 for 50 owners, so a future edit that reaches for a per-user
// call fails instead of quietly making the map 3,400 reads deep.

/** The profile columns map presence needs. A structural type, so callers pass
 *  the rows they already loaded rather than this module re-reading them. */
export interface MapPresenceProfileRow {
  id: string;
  handle?: string | null;
  name?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  show_profile_picture_publicly?: boolean | null;
  verified?: boolean | null;
}

/** The identity a map pin may carry. No location, no counts, no trust. */
export interface MapPresenceProjection {
  id: string;
  handle: string | null;
  displayName: string;
  avatarUrl: string | null;
  verified: boolean;
}

/** The name shown when the owner has NOT opted in to their real name. */
const MAP_PRESENCE_FALLBACK_NAME = "Traveler";

/**
 * Identity for N map-eligible owners, keyed by owner id.
 *
 * Owners the caller passed that are missing from the result do not exist as
 * profiles; a caller should drop them rather than substitute a default, which is
 * why this returns a Map rather than a same-length array.
 *
 * `sc` is used for exactly one read (`nameVisibilitySet`). A read failure there
 * yields an EMPTY allow-set, which means every pin falls back to `@handle` —
 * fail-closed on the name, which is the safe direction: showing a handle to
 * someone who opted in to their real name is a cosmetic regression, showing a
 * real name to someone who did not is the privacy failure.
 */
export async function buildMapPresenceProjections(
  sc: SupabaseClient,
  rows: readonly MapPresenceProfileRow[],
): Promise<Map<string, MapPresenceProjection>> {
  const out = new Map<string, MapPresenceProjection>();
  if (rows.length === 0) return out;

  const allowedRealNames = await nameVisibilitySet(sc, rows.map((r) => r.id));

  for (const prof of rows) {
    const handle = prof.handle ?? null;
    const allowed = allowedRealNames.has(prof.id);
    // THE REAL NAME IS RESOLVED BY THE CHOKE POINT, NOT HERE. `presentedName`
    // returns the name only when `allowed`, applies the canonical
    // `display_name ?? name ?? full_name` order, and TRIMS — so a
    // whitespace-only name falls through to the handle instead of painting a
    // blank pin. Writing `prof.display_name ?? prof.name` inline would be a
    // fourth local copy of a rule that already has three, and this module sits
    // where the guard against exactly that runs.
    const realName = presentedName(prof, allowed);
    out.set(prof.id, {
      id: prof.id,
      handle,
      // The fallback is ASYMMETRIC on purpose, and the asymmetry is inherited
      // from lib/mapTravelers rather than invented: an owner who opted in but
      // has no name shows their bare handle, while one who did not opt in shows
      // `@handle`. The `@` marks "this is a handle, not a name" precisely where
      // a name was withheld.
      displayName: realName
        ?? (allowed
          ? (handle ?? MAP_PRESENCE_FALLBACK_NAME)
          : (handle ? `@${handle}` : MAP_PRESENCE_FALLBACK_NAME)),
      // A flag-only gate, and that is correct HERE and would not be elsewhere:
      // the caller's candidates are already private-excluded and
      // viewer-independent (a map pin carries no follow/friend context), so the
      // only remaining question is whether this owner opted OUT. Default true.
      avatarUrl: prof.show_profile_picture_publicly !== false ? (prof.avatar_url ?? null) : null,
      verified: prof.verified === true,
    });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEWER-RELATIONSHIP LIST IDENTITY (spec §35 / census-passport P169)
//
// P169 states exactly what was left after every per-user consumer adopted
// `buildConsumerProjection`:
//
//     "What actually remains is not four unadopted consumers — it is two BULK
//      LIST endpoints ... the discovery search list and the Compass traveler
//      suggestions. Both still build identity inline, and both do so for
//      exactly the reason the map did — the per-user projection is ~34 reads
//      per target and a list cannot pay it. The batch path they need now
//      exists (buildMapPresenceProjections), but it is not a drop-in for
//      either: the map's projection is viewer-INDEPENDENT (a pin carries no
//      follow/friend context), while both of these gate on the viewer
//      relationship — Discovery suppresses the avatar unless
//      `isFollowing || isFriend || show_profile_picture_publicly`, and Compass
//      suppresses the title entirely for a private non-followed profile.
//      Extending the batch projection with a viewer-relationship input is the
//      remaining work, and it is one job, not two."
//
// This is that one job. The relationships are PASSED IN, not read here, for the
// same reason `buildMapPresenceProjections` takes its rows: both callers already
// load them (Discovery from `user_follows` + `user_friendships`, Compass from
// the same two), and re-reading them here would double the cost of the very
// surfaces that could not afford the per-user path.
//
// ── WHAT THIS OWNS, AND WHAT IT DELIBERATELY LEAVES TO THE CALLER ───────────
// It owns the four facts the two lists were computing identically and, in one
// case, WRONGLY:
//
//   nameAllowed    — may this viewer see this subject's real name
//   presentedName  — what that name is, through `lib/publicIdentity`'s choke
//                    point, which applies `display_name ?? name ?? full_name`
//                    AND TRIMS
//   avatarUrl      — the private-account gate AND the per-owner opt-out
//   verified       — the badge
//
// It does NOT own the FALLBACK label (Discovery falls back to the handle,
// Compass to the username — different products, both defensible), nor what else
// a locked row suppresses (Compass also blanks city and username; Discovery
// keeps them for a followed private account). Those differ on purpose and
// folding them together here would be taking two product decisions under cover
// of a refactor.
//
// ── THE DIVERGENCE THIS CLOSES IS NOT HYPOTHETICAL ──────────────────────────
// `routes/discoverySearch.ts` already resolved the name through
// `presentedName`. `routes/compass.ts` wrote `display_name ?? name ?? username`
// inline — a FOURTH copy of the rule, and the one that disagreed: it does not
// trim, so a subject whose `display_name` is whitespace renders as a blank
// title in the Compass traveler list while every other surface falls through to
// the handle. That is the same class of defect `presentedName`'s own docblock
// records ("One rule, three implementations, and this was the one that
// disagreed") and the reason a shared projection is worth more than a shared
// comment.

/** The profile columns a viewer-aware list row needs. Structural, like `MapPresenceProfileRow`. */
export interface ListIdentityProfileRow {
  id: string;
  handle?: string | null;
  username?: string | null;
  name?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  is_private?: boolean | null;
  show_profile_picture_publicly?: boolean | null;
  verified?: boolean | null;
}

/**
 * The viewer-relationship facts, resolved ONCE for the whole page by the caller.
 *
 * `following` and `friends` are separate because they gate different things: a
 * FOLLOW unlocks a private account's preview, while either a follow or a
 * friendship satisfies the picture opt-out. Collapsing them into one set would
 * quietly unlock private previews for friends who do not follow.
 */
export interface ListViewerRelationships {
  viewerId: string | null;
  following: ReadonlySet<string>;
  friends: ReadonlySet<string>;
  /**
   * The name-visibility allow-set, when the caller ALREADY resolved it.
   *
   * Discovery has to: census-discovery C09's rule — a row whose only match was
   * a hidden name is dropped, so searching someone's name cannot reveal it is
   * theirs — needs the allow-set BEFORE the row survives to be projected. Without
   * this field that caller would read `profile_privacy_settings` twice per
   * search, and a projection that doubles its adopter's read count is a
   * projection that does not get adopted. Omit it and the projection reads it
   * itself, which is what the Compass list does.
   */
  allowedRealNames?: ReadonlySet<string>;
}

export interface ListIdentityProjection {
  id: string;
  /** True when the real name may be shown to this viewer (self is always true). */
  nameAllowed: boolean;
  /** The real name, trimmed, or null — never a fallback; the caller picks that. */
  presentedName: string | null;
  /** A private account this viewer does not follow: the locked-preview state. */
  lockedPreview: boolean;
  /** null when locked, or when the owner opted out and the viewer is neither follower nor friend. */
  avatarUrl: string | null;
  verified: boolean;
}

/**
 * Identity for N list rows against ONE viewer, keyed by subject id.
 *
 * Costs exactly one read for the whole page — the `nameVisibilitySet` call both
 * callers already made — and no per-target read at all. A subject the caller
 * passed that is absent from the result does not exist; callers drop rather than
 * default, which is why this returns a Map.
 *
 * FAIL-CLOSED ON THE NAME, inherited from `buildMapPresenceProjections`: an
 * unreadable visibility table yields an empty allow-set, so every row falls back
 * to its handle. Showing a handle to someone who opted in is cosmetic; showing a
 * real name to someone who did not is the privacy failure.
 */
export async function buildListIdentityProjections(
  sc: SupabaseClient,
  rows: readonly ListIdentityProfileRow[],
  viewer: ListViewerRelationships,
): Promise<Map<string, ListIdentityProjection>> {
  const out = new Map<string, ListIdentityProjection>();
  if (rows.length === 0) return out;

  const allowedRealNames =
    viewer.allowedRealNames ?? (await nameVisibilitySet(sc, rows.map((r) => r.id)));

  for (const prof of rows) {
    // SELF-EXEMPTION BEFORE OPT-IN (census-discovery C10). Both callers exclude
    // the viewer from their own result today, so this branch is unreachable from
    // them — it is here because the rule is the projection's, and a future list
    // that does include the viewer must not have to remember it.
    const isSelf = viewer.viewerId !== null && prof.id === viewer.viewerId;
    const nameAllowed = isSelf || allowedRealNames.has(prof.id);
    const isFollowing = viewer.following.has(prof.id);
    const isFriend = viewer.friends.has(prof.id);
    const lockedPreview = (prof.is_private ?? false) && !isFollowing && !isSelf;
    const showAvatar = isSelf || isFollowing || isFriend || prof.show_profile_picture_publicly !== false;
    out.set(prof.id, {
      id: prof.id,
      nameAllowed,
      presentedName: presentedName(prof, nameAllowed),
      lockedPreview,
      avatarUrl: (!lockedPreview && showAvatar) ? (prof.avatar_url ?? null) : null,
      verified: prof.verified === true,
    });
  }
  return out;
}

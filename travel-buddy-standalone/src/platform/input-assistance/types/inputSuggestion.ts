/**
 * Global Input Intelligence — the canonical InputSuggestion object + the
 * request/response projection contract.
 *
 * Mirrors PGIIA spec §8 (Canonical Suggestion Object) and §41 (API Contract)
 * EXACTLY. The backend gateway returns this UI-ready projection (§42) — it must
 * NOT expose raw trust vectors or hidden policy decisions. The parallel
 * `POST /input-assistance/suggest` build targets these same shapes.
 */
import type { ClientCapabilities } from '../contexts/clientCapabilities.ts';
import type {
  AssistanceType,
  EntityType,
  FreshnessState,
  InputContext,
} from './inputContext.ts';
import type { SuggestionAction } from './suggestionAction.ts';

/**
 * §8 `destination?: SearchDestination` — where a tappable suggestion resolves.
 * A UI-ready projection: a router path plus (optionally) the canonical entity
 * identity, so the client never has to reconstruct routing from internals.
 * Aligns with the existing `searchNav.resolveRoute` destinationRoute contract.
 */
export interface SearchDestination {
  /** Expo Router path (already client-normalised where the server can). */
  route?: string | null;
  entityType?: EntityType;
  entityId?: string;
  /** ISO-3166-1 alpha-2 of a country row, from the server's registry. Never derived from a label. */
  countryCode?: string;
}

/**
 * §8 — the single canonical suggestion object every surface consumes. One
 * shape for entities, completions, actions, corrections, validations,
 * disambiguations, and AI suggestions.
 */
export interface InputSuggestion {
  id: string;
  type: AssistanceType;
  context: InputContext;

  label: string;
  subtitle?: string;
  /** Text to place into the field when accepted (§8, §22 never silently). */
  replacementText?: string;

  entityType?: EntityType;
  entityId?: string;
  canonicalUri?: string;

  action?: SuggestionAction;
  structuredValue?: unknown;

  /** 0..1 — drives §19 progressive disambiguation tiers. */
  confidence?: number;
  freshness?: FreshnessState;

  /**
   * §20 display context — verification / trust, where appropriate. Mirrors the
   * server's `InputSuggestion` (`artifacts/api-server/src/lib/inputAssistance/types.ts`).
   * Present only when TRUE: an absent key is "not applicable", never a negative
   * claim about a person.
   */
  verified?: boolean;
  official?: boolean;

  /**
   * §20/§24 Hidden Gem protection label. `'hidden'` means the gem's sensitivity
   * level denies placement entirely; `'approximate'` means it may carry a
   * centroid. Never a coordinate, and `'exact'` is not producible.
   */
  locationPrecision?: 'approximate' | 'hidden'; /** §28 G176 — a coarse distance band; rendered only through `distanceBandLabel`, which refuses unknown values. */ distanceBand?: string; /** §20 G179 — the viewer's own relationship to a typed place ('in_trip' | 'saved'); rendered only through `relationshipBadge`, which refuses unknown values. */ relationship?: string; /** §28 G177 — an event's current availability ('full' | 'waitlist'); rendered only through `availabilityBadge`, which refuses unknown values. */ availability?: string; /** §9 step 9 / census G222 — the required attribution of the provider a `source: 'provider'` row came from; the picker shows it under that row's section. */ attribution?: string;

  source:
    | 'canonical'
    | 'recent'
    | 'memory'
    | 'live_intelligence'
    | 'provider'
    | 'local'
    | 'ai';

  /** "Why this is suggested" (§28) — human-readable, optional. */
  reason?: string;
  destination?: SearchDestination;
  policyVersion: string;
}

/**
 * §22/§29 — the coarse, non-private creation draft a writing field may hand the
 * gateway so AI-assisted writing (§22) and the compass structured refs (§56) get
 * city-level context. DELIBERATELY coordinate-free and address-free: only the
 * coarse fields the backend's `buildPermittedWritingContext` reads. Precise
 * location (lat/lng, street address) is NEVER carried here (§29) — the client
 * simply does not include it.
 */
export interface WritingDraft {
  name?: string;
  city?: string;
  country?: string;
  category?: string;
  /** Coarse ISO dates (not a precise location) — permitted (§29). */
  startDate?: string;
  endDate?: string;
}

/**
 * §41 — request body for the canonical suggest endpoint. `sessionContext`
 * carries the bounded, permitted task context (§16) — never persistent prefs.
 */
export interface SuggestRequest {
  context: InputContext;
  fieldId: string;
  text: string;
  limit?: number;
  sessionContext?: InputSessionContext;
  /**
   * §22 — per-request OPT-IN for AI-assisted writing / compass-prompt
   * continuation. Absent/false ⇒ the gateway never runs the (separately
   * flag-gated) AI writer, so the field behaves exactly as it does with no AI.
   * Only the user's explicit gesture sets this true.
   */
  aiAssist?: boolean;
  /**
   * §45 / OD-INPUT-1: this device's account opted in to outcome learning. A
   * hint the server re-checks against the stored consent; sent only as a
   * literal true (services/suggestBody.ts), and only while the gate is open.
   */
  outcomeLearning?: boolean;
  /** §29 coarse city-level context for AI writing / compass refs (no coordinates). */
  city?: string | null;
  /** §29 coarse creation draft for AI writing / compass refs (no coordinates). */
  draft?: WritingDraft;
  /** §18 IANA timezone for temporal phrasing (optional, coarse). */
  tz?: string | null;
  /**
   * §48 (census G343) — the capability handshake's REQUEST half: which
   * assistance types this surface can render and which action types it can
   * resolve. Optional, and omitting it is served exactly as before the
   * handshake existed. It can only ever NARROW: the server intersects it with
   * the field's own §6 policy, so nothing here can widen what a field may emit.
   */
  client?: ClientCapabilities;
}

/**
 * §16 / §41 — bounded task/session context shared between fields in the same
 * task. Deliberately narrow: only IDs the server may use to bias ranking. Must
 * not silently change unrelated persistent preferences (§16).
 */
export interface InputSessionContext {
  tripId?: string;
  cityId?: string;
  countryId?: string;
  eventId?: string;
  /** Coarse location for geographic ranking (§15). */
  lat?: number;
  lng?: number;
  /** IANA timezone for temporal intent parsing ("tonight" etc., §18). */
  tz?: string;
  /** §23 — candidate trip/event window (ISO), so the gateway can explain a date
   *  conflict with the viewer's existing plans. A NEW entity has no id yet to look
   *  its window up by, so the window is passed explicitly. Optional + additive. */
  startDate?: string;
  endDate?: string;
  /** Current app surface, for context-aware zero-state (§14, §56). */
  surface?: string;
}

/**
 * §41 / §42 — the UI-ready projection returned by the gateway. `requestId`
 * lets the client's sequence guard correlate responses (§33 race safety).
 */
export interface SuggestResponse {
  requestId: string;
  policyVersion: string;
  /** §48 (census G341) — the ENVELOPE's shape version, independent of the
   *  policy's. Absent from a serve older than 2026-09-21; absent means 1. */
  schemaVersion?: number;
  /** §48 (census G343) — what the serve honoured of what this client declared. */
  capabilities?: {
    schemaVersion: number;
    suggestionTypes: AssistanceType[];
    withheldForClient: number;
  };
  suggestions: InputSuggestion[];
}

/**
 * Client-side outcome of a suggest call. Never throws — degrades to
 * `{ ok: false }` so a 404 (backend not deployed yet) or a network failure
 * yields "no suggestions", never a crash (§38 failure fallback ladder). The
 * `aborted` flag lets the hook's sequence guard ignore superseded requests.
 */
export type SuggestResult =
  | {
      ok: true;
      requestId: string;
      policyVersion: string;
      suggestions: InputSuggestion[];
      /**
       * §44/§57 — the SERVE's own wall-clock cost, measured on the server and
       * carried on the envelope. Optional: an older deployment omits it.
       *
       * Census G372 read "No latency instrumentation anywhere; the response
       * carries no server timing". Subtracting it from the round trip the
       * device measured gives the network, which is the part neither side can
       * see alone.
       */
      serverMs?: number;
      /** §48 — the serve's response-shape version (census G341). */
      schemaVersion?: number;
      /**
       * census-discovery §80 (DV-83) — the serve's coverage in the Discovery
       * refusal vocabulary. `nothing`: the entity candidates are absent BECAUSE
       * a read failed; `partial`: some sources failed, the rows present are
       * real. Absent when the serve read everything (and from older servers).
       */
      refusal?: SuggestRefusal;
    }
  | { ok: false; aborted: boolean; unavailable: boolean; error: string };

/** census-discovery §80 — the gateway envelope's coverage (lib/discoveryRefusal.ts's shape). */
export interface SuggestRefusal {
  class: string;
  code: string;
  route: string;
  coverage: 'nothing' | 'partial';
  failedSources?: string[];
}

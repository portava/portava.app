/**
 * Suggestion Projection (§42).
 *
 * Converts the INTERNAL SearchResult (./searchCandidates) into the UI-ready
 * InputSuggestion (§8). This is the boundary the spec calls out: the server
 * returns a UI-ready projection and NEVER exposes raw trust vectors, private
 * ranking features, or hidden policy decisions. Only a fixed, safe subset of
 * SearchResult is copied out; internal metadata (owner ids, like counts, host
 * ids, raw coordinates, privacyState/accessState) is deliberately dropped.
 *
 * It also builds the non-entity suggestion shapes that keep the surface free of
 * dead rows (§13): a "search for" query completion (resolves to submit_search)
 * and static Compass prompt starters (§56, resolve to editable replace_text —
 * never silently inserted, §22).
 */
import type { SearchResult } from './searchCandidates';
import { matchTier } from './searchQueryHelpers';
import type { CanonicalRow } from '../canonicalLocations';
import type { CanonicalCityBinding, GeoDefault } from './geoResolver';
import { cityBinding, airportCityBinding } from './geoResolver';
import type { StaticAirport } from '../../services/airport/StaticAirportData';
import { parseCountryCodeParam } from '../countryCodes';
import { searchTypeToEntity, type DispatchSearchType } from './entityMap';
import {
  applyTemporalFit,
  applyTrustConfidence,
  applyFeasibility,
  applyTripFit,
  applyRelationshipFit,
  applySpamRisk, applyPrivacyRisk, privacyRisk, applyStaleness, staleness,
  gemLocationPrecision,
  type TemporalWindow,
} from './rankingSignals';
import type { CanonicalVenueBinding } from './geoResolver'; import { rowDistanceBand } from './distanceBand';
import type {
  InputContext,
  InputSuggestion,
  SuggestionAction,
  AssistanceType,
} from './types';

// Match tier (3 exact / 2 prefix / 1 substring / 0 none) → a bounded confidence
// the client can display. This reuses the same matchTier the search path uses,
// so confidence tracks the existing ranking rather than a second scheme.
function tierConfidence(tier: number): number {
  switch (tier) {
    case 3: return 0.99;
    case 2: return 0.85;
    case 1: return 0.6;
    default: return 0.4;
  }
}

/** §15 signals the caller resolved once per request and passes down. */
export interface ProjectionSignals {
  allowPersonalization?: boolean;
  /**
   * §18 normalized temporal window parsed from the user's own text, or null
   * when the text carries no time operator. Feeds TemporalFit (§15).
   */
  temporalWindow?: TemporalWindow | null;
  /**
   * §18 task feasibility: the ACTIVE TASK (session city / Trip window) makes
   * this row less appropriate. A demotion, never a removal — see taskContext.ts.
   */
  demoted?: boolean;
  /** §15 TripFit: this row sits inside the active Trip's city. */
  tripFit?: boolean;
  /**
   * §17/G109 structured binding for a VENUE row, resolved once per request by
   * the gateway (the country lives on `canonical_locations`, so it needs a read
   * this pure projector must not make). Null or absent means no binding — which
   * is also what an unreadable canonical row produces, deliberately: see
   * `resolveVenueBindings` for why an outage must not render as `country: null`.
   */
  venueBinding?: CanonicalVenueBinding | null; /** §28 G176 — the viewer's own position, used only for a coarse band. */ origin?: { lat: number | null; lng: number | null } | null;
}

/**
 * Project one internal SearchResult into a UI-ready InputSuggestion.
 *
 * Every row resolves: entity rows carry a resolvable `open_entity` action AND a
 * canonical destination, so nothing is a dead row (§13). `freshness` is left
 * UNSET — Phase 1 does not wire the LiveSuggestionService, and a live label must
 * never be fabricated when live state is unavailable (§31).
 *
 * §15 ranking signals (Phase 9). The base confidence is still the match tier —
 * ExactMatch/PrefixMatch, unchanged — and TrustConfidence then TemporalFit are
 * applied on top by `rankingSignals.ts`. Both are no-ops on a row that carries
 * neither a trust flag nor a start time, so every existing row's confidence is
 * byte-identical to its pre-Phase-9 value.
 */
export function projectSearchResult(
  r: SearchResult,
  context: InputContext,
  policyVersion: string,
  q: string,
  signals: ProjectionSignals = {},
): InputSuggestion {
  const entityType = searchTypeToEntity(r.type as DispatchSearchType);
  // §15 signal stack. Order is deliberate: the boosts (Trust, Temporal, TripFit)
  // are applied first and each is clamped by SIGNAL_CEILING, then the penalties
  // (SpamRisk, PrivacyRisk G103, Staleness G104, infeasibility) subtract from it —
  // so a stuffed, restricted or out-of-task row cannot boost its way back above.
  const confidence = applyFeasibility(
    applyStaleness(applyPrivacyRisk(applySpamRisk(
      applyRelationshipFit(
        applyTripFit(
          applyTemporalFit(
            applyTrustConfidence(
              tierConfidence(matchTier(r.title, q, r.subtitle)),
              r.verified,
              r.isOfficial,
            ),
            r.startsAt,
            signals.temporalWindow ?? null,
          ),
          signals.tripFit === true,
        ),
        signals.allowPersonalization === true &&
          (r.type === 'travelers' || r.type === 'buddies') &&
          r.actionState?.isFollowing === true,
      ),
      `${r.title} ${r.subtitle ?? ''}`,
    ), privacyRisk(r)), staleness(r, signals.temporalWindow ?? null, Date.now())),
    signals.demoted === true || eventUnavailable(r, context), // §20 G123: a FULL event the viewer is not going to, where the operating state is relevant (operatingStatus.ts)
  );

  // Canonical registry rows carry source:"canonical" in metadata; every other
  // entity from dispatchSearch is likewise a canonical Portava entity match.
  const source: InputSuggestion['source'] = 'canonical';

  const action: SuggestionAction = {
    type: 'open_entity',
    entityType,
    entityId: r.id,
  };

  const suggestion: InputSuggestion = {
    id: `${context}:${r.type}:${r.id}`,
    type: 'entity',
    context,
    label: r.title,
    entityType,
    entityId: r.id,
    action,
    confidence,
    source,
    policyVersion,
  };

  // §17/G109: selecting a venue prefills City / Country / Coordinates /
  // Timezone. Set only when the gateway resolved one, so a row with no binding
  // carries no key and the client cannot mistake an absent binding for a venue
  // that is in no city.
  if (signals.venueBinding) suggestion.structuredValue = signals.venueBinding;

  // Only copy display-safe optional fields — NEVER internal metadata (§42).
  if (r.subtitle) suggestion.subtitle = r.subtitle;
  if (r.matchedReason) suggestion.reason = r.matchedReason; const band = rowDistanceBand(r, signals.origin); if (band) suggestion.distanceBand = band; // §28 G176
  // §20 verification / trust context. Set only when TRUE, so a row that is not
  // a person carries neither key and no reader can mistake an absent flag for a
  // negative claim about somebody.
  if (r.verified === true) suggestion.verified = true;
  if (r.isOfficial === true) suggestion.official = true;
  // §20/§24 Hidden Gem protection label — a precision word, never a position.
  const precision = entityType === 'hidden_gem' ? gemLocationPrecision(r.metadata) : undefined;
  if (precision) suggestion.locationPrecision = precision; const availability = eventAvailability(r); if (availability) suggestion.availability = availability; // §28 G177: an event's current availability; open / unknown states nothing
  if (r.destinationRoute) {
    suggestion.destination = { route: r.destinationRoute, entityType, entityId: r.id };
    // A country row carries its authoritative ISO code (searchCandidates sets it
    // from the registry); copied only when it parses, so a label never stands in.
    if (entityType === 'country') {
      const cc = parseCountryCodeParam((r.metadata as { countryCode?: unknown } | null | undefined)?.countryCode);
      if (cc) suggestion.destination.countryCode = cc;
    }
    suggestion.canonicalUri = `portava:${r.destinationRoute}`;
  }

  return suggestion;
}

// ── Geographic core projection (§12/§17/§19/§53) ──────────────────────────────

function citySlug(name: string): string {
  return `/city/${encodeURIComponent((name || '').toLowerCase())}`;
}

/**
 * Project a canonical city row for a geographic PICKER context. Selecting it
 * sets the §17/§53 structured binding (city_id + country + coordinates +
 * timezone) so dependent fields prefill — visibly and editably (§17). When
 * `disambiguation` is set (§19) the row is a ranked CHOICE, not an auto-pick,
 * and its confidence is capped in the MEDIUM band so the client never
 * auto-replaces on it.
 */
export function projectCanonicalCity(
  row: CanonicalRow,
  context: InputContext,
  policyVersion: string,
  q: string,
  opts: { disambiguation?: boolean } = {},
): InputSuggestion {
  const label = row.name || row.display_name;
  const subtitle = [row.region, row.country].filter(Boolean).join(', ') || null;
  const binding: CanonicalCityBinding = cityBinding(row);
  const disambiguation = opts.disambiguation === true;
  const confidence = disambiguation
    ? 0.55 // MEDIUM (§19): a ranked choice, never an auto-replace
    : tierConfidence(matchTier(label, q, subtitle));

  const suggestion: InputSuggestion = {
    id: `${context}:city:${row.id}`,
    type: disambiguation ? 'disambiguation' : 'entity',
    context,
    label,
    entityType: 'city',
    entityId: row.id,
    // Selecting a picker city BINDS the field to the canonical value (§17/§53).
    action: { type: 'set_structured_value', value: binding },
    structuredValue: binding,
    confidence,
    source: 'canonical',
    destination: { route: citySlug(label), entityType: 'city', entityId: row.id },
    canonicalUri: `portava:${citySlug(label)}`,
    policyVersion,
  };
  if (subtitle) suggestion.subtitle = subtitle;
  if (disambiguation && row.country) suggestion.reason = row.country;
  return suggestion;
}

/**
 * Project an airport-code match as a DISAMBIGUATION choice pointing at the
 * airport's CITY (§12 airport/city ambiguity). A bare code ("DAD") is never
 * silently resolved to a city; the user is offered the city explicitly.
 */
export function projectAirportDisambiguation(
  airport: StaticAirport,
  context: InputContext,
  policyVersion: string,
): InputSuggestion {
  const binding = airportCityBinding(airport);
  return {
    id: `${context}:airport:${airport.iataCode}`,
    type: 'disambiguation',
    context,
    label: airport.city,
    subtitle: `${airport.iataCode} · ${airport.country}`,
    entityType: 'city',
    action: { type: 'set_structured_value', value: binding },
    structuredValue: binding,
    confidence: 0.5, // MEDIUM — a clarification choice, not an auto-pick (§19)
    source: 'canonical',
    reason: `${airport.iataCode} airport`,
    destination: { route: citySlug(airport.city), entityType: 'city' },
    policyVersion,
  };
}

/**
 * Project a zero-character default (§14/§53): the viewer's current city or an
 * active/upcoming Trip destination. Bindable when it resolved to a canonical
 * city; otherwise it drops the raw name into the field (editable, never a
 * silent commit).
 */
export function projectGeoDefault(
  def: GeoDefault,
  context: InputContext,
  policyVersion: string,
  index: number,
): InputSuggestion {
  const action: SuggestionAction = def.binding
    ? { type: 'set_structured_value', value: def.binding }
    : { type: 'replace_text', text: def.label };
  const suggestion: InputSuggestion = {
    id: `${context}:default:${def.kind}:${index}`,
    type: 'recent',
    context,
    label: def.label,
    action,
    confidence: 0.7,
    source: def.kind === 'current' ? 'local' : 'recent',
    reason: def.reason,
    policyVersion,
  };
  if (def.subtitle) suggestion.subtitle = def.subtitle;
  if (def.binding) {
    suggestion.structuredValue = def.binding;
    suggestion.entityType = 'city';
    if (def.binding.cityId) suggestion.entityId = def.binding.cityId;
    suggestion.destination = { route: citySlug(def.label), entityType: 'city' };
  } else {
    suggestion.replacementText = def.label;
  }
  return suggestion;
}

/**
 * The "SEARCH FOR" query completion row (§13). Tapping it submits a search.
 * Only produced when the policy allows the `completion` type.
 */
export function buildQueryCompletion(
  context: InputContext,
  policyVersion: string,
  q: string,
): InputSuggestion {
  return {
    id: `${context}:completion:${q}`,
    type: 'completion',
    context,
    label: `Search "${q}"`,
    replacementText: q,
    action: { type: 'submit_search', query: q },
    confidence: 0.3,
    source: 'local',
    policyVersion,
  };
}

// Compass prompt starters (§56). DETERMINISTIC canned prompts — NOT model
// output — so they always work (offline, or when the Compass AI is unavailable).
// Real model-generated AI writing/continuation (§22) is produced separately in
// aiWriting.ts and is opt-in + flag-gated. Starters resolve to an editable
// replace_text action so nothing is ever silently inserted (§22).
/**
 * THE curated starter set — one list, served through the gateway to every
 * surface (census-compass CG-01 / census-input-intelligence G359: the client
 * used to carry its own copy in compassPrompt.ts and never asked). Each entry
 * is a short chip label plus the full prompt the tap seeds.
 */
export const COMPASS_STARTER_SET: ReadonlyArray<{ id: string; label: string; prompt: string }> = [
  { id: 'right_now', label: 'Right now', prompt: 'What should I do right now?' },
  { id: 'tonight', label: 'Tonight', prompt: 'What should I do tonight?' },
  { id: 'meet', label: 'Meet people', prompt: "Help me meet people nearby — who's around and what's social right now?" },
  { id: 'build_day', label: 'Build my day', prompt: 'Build my day — plan out the rest of today for me.' },
  { id: 'surprise', label: 'Surprise me', prompt: "Surprise me with something I wouldn't have thought of." },
  { id: 'my_trip', label: 'My trip', prompt: "What's the status of my trip and what should I do next on it?" },
  { id: 'eat_nearby', label: 'Eat nearby', prompt: 'Where should I eat nearby?' },
  { id: 'after_this', label: 'After this', prompt: 'Where should we go after this?' },
  { id: 'hidden_gem', label: 'Hidden gem', prompt: 'Find a hidden gem.' },
];
const COMPASS_STARTERS = COMPASS_STARTER_SET.map((s) => s.prompt);

/** Context Compass starters can tailor to (surface / Trip), coarse only (§56). */
export interface CompassStarterContext {
  city?: string | null;
  cityId?: string | null;
  tripId?: string | null; /** The question as this reader would type it: what they type finds it in their language too. */ inOtherWords?: (english: string) => string; /** What was typed, as it was typed: `q` has Thai and Cyrillic letters in Latin ones. */ typed?: string;
}

/**
 * Build CONTEXTUAL Compass prompt starters filtered to the typed prefix (§56).
 * When the current surface/Trip carries a city, a couple of starters are tailored
 * to it; a Trip in context adds a planning starter. Every row also carries a
 * coarse `structuredValue` ({surface, city, cityId, tripId}) so Compass receives
 * structured intent + permitted entities, not a raw string. Only called when the
 * policy has allowAI=true AND allows the `ai_suggestion` type.
 */
export function buildCompassStarters(
  context: InputContext,
  policyVersion: string,
  q: string,
  max: number,
  ctx: CompassStarterContext = {},
): InputSuggestion[] {
  const city = ctx.city && ctx.city.trim().length > 0 ? ctx.city.trim() : null;
  // Contextual starters first (surface/Trip-aware), then the generic fallbacks.
  const contextual: string[] = [];
  if (city) {
    contextual.push(`Where should I go in ${city} tonight?`);
    contextual.push(`Where should I eat in ${city}?`);
  }
  if (ctx.tripId) contextual.push('What should I plan next for my trip?');
  const pool = [...contextual, ...COMPASS_STARTERS];
  // De-dupe while preserving order (contextual variants can echo a generic one).
  const seen = new Set<string>();
  const ordered = pool.filter((s) => (seen.has(s) ? false : (seen.add(s), true)));

  const needle = q.trim().toLowerCase();
  const matched = needle.length === 0
    ? ordered
    : ordered.filter((s) => s.toLowerCase().includes(needle) || needle.length < 3 || foundInOtherWords(s, ctx.inOtherWords?.(s), (ctx.typed ?? q).trim()));

  // Coarse structured refs (§56) — no coordinates, only opaque ids + city label.
  const structured: Record<string, unknown> = { kind: 'compass_prompt', surface: 'compass' };
  if (city) structured.city = city;
  if (ctx.cityId) structured.cityId = ctx.cityId;
  if (ctx.tripId) structured.tripId = ctx.tripId;

  // A curated starter is served under its short chip label; a contextual one
  // under a label of the same shape, so a client renders one vocabulary.
  const labelOf = (text: string): string => {
    const curated = COMPASS_STARTER_SET.find((s) => s.prompt === text);
    if (curated) return curated.label;
    if (city && text === `Where should I go in ${city} tonight?`) return `Tonight in ${city}`;
    if (city && text === `Where should I eat in ${city}?`) return `Eat in ${city}`;
    if (text === 'What should I plan next for my trip?') return 'Next on my trip';
    return text;
  };
  const starterIdOf = (text: string): string | null => COMPASS_STARTER_SET.find((s) => s.prompt === text)?.id ?? null;

  return matched.slice(0, Math.max(0, max)).map((text, i): InputSuggestion => ({
    id: `${context}:ai:${i}`,
    type: 'ai_suggestion',
    context,
    label: labelOf(text),
    replacementText: text,
    action: { type: 'replace_text', text },
    // Structured refs travel with the suggestion so Compass is handed intent +
    // permitted entities, not just the prompt string. `starterId` names the
    // curated starter (null for a contextual one) so a client keys chips
    // stably across serves.
    structuredValue: { ...structured, starterId: starterIdOf(text) },
    confidence: 0.5,
    source: 'ai',
    reason: 'Suggested prompt',
    policyVersion,
  }));
}

// Ordering priority by assistance type: canonical entities first, then recents,
// then query completions, and AI suggestions LAST — enforcing §9's rule that AI
// must never outrank a strong canonical entity match.
const TYPE_RANK: Record<AssistanceType, number> = {
  entity: 0,
  recent: 1,
  personalized: 2,
  structured_value: 3,
  disambiguation: 4,
  completion: 5,
  correction: 6,
  validation: 7,
  action: 8,
  ai_suggestion: 9,
};

/**
 * Stable ordering + cap. Primary: assistance-type rank (§9 trust order).
 * Secondary: confidence desc. Ties keep input order (stable).
 */
export function orderSuggestions(
  suggestions: InputSuggestion[],
  limit: number, trustCtx: TrustOrderContext = {}, // §9 G53 — the request's query and task, which the positions read
): InputSuggestion[] {
  return suggestions
    .map((s, i) => ({ s, i, p: trustPosition(s, trustCtx) }))
    .sort((a, b) => {
      const ra = a.p; // §9 G53: the eleven-position trust order (`trustPosition`, foot of this file)
      const rb = b.p; // replaces the type-only TYPE_RANK, which it still reads for non-candidate rows
      if (ra !== rb) return ra - rb;
      const ca = a.s.confidence ?? 0;
      const cb = b.s.confidence ?? 0;
      if (ca !== cb) return cb - ca;
      return a.i - b.i;
    })
    .map((x) => x.s)
    .slice(0, Math.max(0, limit));
}

/**
 * §13 requires the global-search result to keep its "SEARCH FOR" query-
 * completion row(s) available: a mixed result must be able to show BOTH the
 * matched entities AND a submittable-search row, and the completion must never
 * be silently capped out by a long run of entity rows (which always sort ahead
 * of it under §9 trust order).
 *
 * This orders exactly like `orderSuggestions` — so §9 order still holds
 * (entities lead, completions trail) — but RESERVES up to `reserve` slots for
 * suggestions whose type is in `reservedTypes` so at least one survives the cap
 * whenever the field produced one. Primary (non-reserved) rows keep priority
 * for the remaining slots, and when nothing else matched the reserved rows still
 * show (never an empty result while a submittable search exists). The total is
 * still capped at `limit`, so `maxSuggestions` is never exceeded.
 */
export function orderSuggestionsReserving(
  suggestions: InputSuggestion[],
  limit: number,
  reservedTypes: ReadonlySet<AssistanceType>,
  reserve: number, trustCtx: TrustOrderContext = {}, // §9 G53
): InputSuggestion[] {
  const cap = Math.max(0, limit);
  if (cap === 0) return [];
  const ordered = orderSuggestions(suggestions, Number.POSITIVE_INFINITY, trustCtx);
  const reservedRows = ordered.filter((s) => reservedTypes.has(s.type));
  if (reservedRows.length === 0) return ordered.slice(0, cap);
  const primaryRows = ordered.filter((s) => !reservedTypes.has(s.type));

  const wantReserved = Math.min(Math.max(0, reserve), reservedRows.length);
  // Never starve the primary rows: when primary rows exist, keep the reservation
  // strictly below the cap so entities still lead. With no primary rows the
  // reserved rows are the only useful output, so they may fill the whole cap.
  const protect = primaryRows.length > 0
    ? Math.min(wantReserved, Math.max(0, cap - 1))
    : Math.min(wantReserved, cap);
  const keepPrimary = primaryRows.slice(0, Math.max(0, cap - protect));
  const keepReserved = reservedRows.slice(0, Math.max(0, cap - keepPrimary.length));
  return orderSuggestions([...keepPrimary, ...keepReserved], cap, trustCtx);
}

/**
 * §13 "No dead suggestion rows": every returned suggestion must resolve to
 * something the client can act on — an inline action, a canonical entity id, or
 * a routable destination. Tapping an entity opens/resolves it; tapping a
 * completion submits a search; there is never a row that does nothing.
 */
export function isResolvable(s: InputSuggestion): boolean {
  return (
    s.action != null ||
    (typeof s.entityId === 'string' && s.entityId.length > 0) ||
    (s.destination != null && typeof s.destination.route === 'string' && s.destination.route.length > 0)
  );
}

/**
 * Server-side safety net for §13: drop any non-resolvable row so a "dead" row
 * can never reach the client even if a future projector forgets to attach an
 * action/entity/destination. The real projections above always produce a
 * resolvable row; this guarantees the invariant regardless.
 */
export function dropDeadRows(suggestions: InputSuggestion[]): InputSuggestion[] {
  return suggestions.filter(isResolvable);
}

// ── §9 the default trust order, as eleven positions (census G53) ─────────────
//
// §9: "Different fields may change weights, but the default trust order is
// deterministic: 1. Exact canonical Portava entity 2. Strong canonical prefix /
// alias match 3. Current task and selected-field context 4. Current / upcoming
// Trip context 5. Nearby geographic relevance 6. Recent user selection 7. Saved /
// followed / explicit relationship 8. Fresh Live Intelligence relevance
// 9. Approved external provider candidate 10. Generic query completion
// 11. AI-generated suggestion."
//
// WHAT WAS THERE. `orderSuggestions` sorted on a rank over the ASSISTANCE TYPE
// (TYPE_RANK above) and then on confidence. That reproduced steps 1, 2, 6, 7, 10
// and 11. Steps 3–5 and 8 were confidence NUDGES (the §16 session bias, TripFit's
// +0.05, Freshness's +0.06/+0.03), so a row's task, Trip, place or live claim
// could be outweighed by any other term, and step 9 had no position at all.
//
// WHAT THIS IS. Every row gets a POSITION from the reason it is in the list, the
// best (lowest) one it qualifies for; confidence only orders rows inside one
// position, and input order breaks the last tie. The nudges still apply, but only
// inside a position. Positions are spaced by ten so the rows §9 does not name can
// sit between them without renumbering §9's own eleven:
//
//   10  canonical entity, EXACT text match                         (§9 step 1)
//   20  canonical entity, prefix or ALIAS text match (an alias hit is
//       step 2 however exact its expansion)                         (§9 step 2)
//   30  the task's own canonical city (§16 session carryover)      (§9 step 3)
//   40  inside the active Trip's city (TripFit), or a zero-state
//       Current / Upcoming Trip destination                        (§9 step 4)
//   50  near the viewer: a band under 3 km, or the zero-state
//       current location                                           (§9 step 5)
//   60  a recent selection                                         (§9 step 6)
//   70  saved (a `recent`-typed saved place) / learned (`personalized`) (§9 step 7)
//   80  a canonical row whose claim is a FRESH live state          (§9 step 8)
//   85  any other canonical row (a weak text match, no context)    (not in §9)
//   88  a structured value, 89 a disambiguation choice             (not candidate
//       sources; they keep TYPE_RANK's place just before the completion)
//   90  an approved external provider candidate (`source: 'provider'`) (step 9)
//  100  the query completion                                       (§9 step 10)
//  101  correction, 102 validation, 103 action                     (TYPE_RANK's
//       place just after the completion, unchanged)
//  110  an AI-generated suggestion                                 (§9 step 11)
//
// TEXT POSITIONS AND DEMOTIONS. Steps 1–2 read the row's text-match tier against
// the typed query and its alias expansion (§10). A row keeps its text position
// only while its confidence is at least the base of the tier below it
// (`tierConfidence`): the §15/§18 terms that are MEANT to cross a tier — SpamRisk,
// Impersonation, Infeasibility, a heavy Diversity repeat — still cross it, and a
// row they push out of steps 1–2 is placed by its other claims. The within-tier
// terms (PrivacyRisk, Staleness, the boosts) never move a row out of its position.
//
// Without a query (the zero state, or a caller that passes no context) no row
// claims steps 1–2, and every other position is read from the row alone, so the
// comparator is total and deterministic for every caller.

/** What the positions read from the request (all optional; absent ⇒ that claim is not made). */
export interface TrustOrderContext {
  /** The typed query as the gateway searched it (§10 `norm.query`). */
  query?: string;
  /** The same query after the alias table (§10 `norm.aliased`) — an alias hit is step 2. */
  aliasedQuery?: string;
  /** §16 the field's task city (`sessionContext.cityId`) — step 3. */
  taskCityId?: string | null;
  /** §15 TripFit: rows inside the active Trip's city (taskContext.classifyFeasibility) — step 4. */
  tripFitIds?: ReadonlySet<string>;
}

/** §9's positions, by name (spaced by ten; see the table above). */
export const TRUST_POSITION = {
  exactCanonical: 10,
  prefixOrAliasCanonical: 20,
  taskContext: 30,
  tripContext: 40,
  nearby: 50,
  recentSelection: 60,
  savedOrFollowed: 70,
  liveRelevance: 80,
  otherCanonical: 85,
  providerCandidate: 90,
  queryCompletion: 100,
  aiSuggestion: 110,
  unknown: 120,
} as const;

/** "Nearby" (§9 step 5): the app's own coarse bands under 3 km (distanceBand.ts). */
export const NEARBY_DISTANCE_BANDS: ReadonlySet<string> = new Set(['<0.5km', '0.5-1km', '1-3km']);
/** The live states §15's Freshness term rewards (liveSuggestions.ts) — "fresh" live relevance. */
const FRESH_LIVE_STATES: ReadonlySet<string> = new Set(['fresh', 'recently_confirmed']);

/**
 * The row's text-match tiers: against the typed query (`direct`, the tier its
 * confidence was scored from — projectSearchResult / projectCanonicalCity) and
 * against the alias expansion (`alias`, 0 when the table changed nothing).
 */
function textTiersOf(s: InputSuggestion, ctx: TrustOrderContext): { direct: number; alias: number } {
  const q = (ctx.query ?? '').trim();
  if (q.length === 0) return { direct: 0, alias: 0 };
  const direct = matchTier(s.label, q, s.subtitle);
  const a = (ctx.aliasedQuery ?? '').trim();
  const alias = a.length > 0 && a.toLowerCase() !== q.toLowerCase() ? matchTier(s.label, a, s.subtitle) : 0;
  return { direct, alias };
}

/**
 * A SAVED place (savedEntities.ts#projectSavedPlace). The projector types it
 * `recent` (it renders in the zero-state's recent slot) but it is §9's step 7,
 * "saved", not step 6; its id names it.
 */
function isSavedRow(s: InputSuggestion): boolean {
  return /:saved:place:/.test(s.id);
}

/** The zero-state geographic defaults (`projectGeoDefault`): their kind is in the row id. */
function geoDefaultKind(s: InputSuggestion): string | null {
  const m = /:default:(current|active_trip|upcoming_trip):\d+$/.exec(s.id);
  return m ? m[1] : null;
}

/** The position of one row in §9's default trust order (lower first). Pure. */
export function trustPosition(s: InputSuggestion, ctx: TrustOrderContext = {}): number {
  if (s.type === 'ai_suggestion' || s.source === 'ai') return TRUST_POSITION.aiSuggestion;
  if (s.type === 'completion') return TRUST_POSITION.queryCompletion;
  if (s.source === 'provider') return TRUST_POSITION.providerCandidate;
  if (s.type === 'recent' || s.type === 'personalized') {
    const kind = geoDefaultKind(s);
    if (kind === 'active_trip' || kind === 'upcoming_trip') return TRUST_POSITION.tripContext;
    if (kind === 'current') return TRUST_POSITION.nearby;
    if (isSavedRow(s)) return TRUST_POSITION.savedOrFollowed;
    return s.type === 'recent' ? TRUST_POSITION.recentSelection : TRUST_POSITION.savedOrFollowed;
  }
  if (s.type !== 'entity') {
    const r = TYPE_RANK[s.type];
    if (r === undefined) return TRUST_POSITION.unknown;
    return r < TYPE_RANK.completion ? 85 + r : 95 + r;
  }
  const { direct, alias } = textTiersOf(s, ctx);
  const conf = s.confidence ?? 0;
  // Step 1 is an exact match of what the person TYPED. An alias hit is §9's
  // "alias match", step 2, however exact the expansion; its confidence was scored
  // against the typed text, so it is re-based onto the alias tier before the
  // demotion floor is applied (a demotion still crosses; the alias itself does not).
  if (direct === 3 && conf >= tierConfidence(2)) return TRUST_POSITION.exactCanonical;
  const best = Math.max(direct, alias);
  const rebased = conf + tierConfidence(best) - tierConfidence(direct);
  if (best >= 2 && rebased >= tierConfidence(1)) return TRUST_POSITION.prefixOrAliasCanonical;
  const id = typeof s.entityId === 'string' && s.entityId.length > 0 ? s.entityId : null;
  if (id && ctx.taskCityId && id === ctx.taskCityId) return TRUST_POSITION.taskContext;
  if (id && ctx.tripFitIds?.has(id)) return TRUST_POSITION.tripContext;
  if (s.distanceBand && NEARBY_DISTANCE_BANDS.has(s.distanceBand)) return TRUST_POSITION.nearby;
  if (s.freshness && FRESH_LIVE_STATES.has(s.freshness.state)) return TRUST_POSITION.liveRelevance;
  return TRUST_POSITION.otherCanonical;
}

// §20 G123 / §28 G177 (wave 4) — imported at the foot so no cited line above moves.
import { eventAvailability, eventUnavailable } from './operatingStatus';

/** Whether a question has the typed letters in it as this reader would write it. Accents may be left out: "donde puedo comer" is "¿Dónde puedo comer?". */
function foundInOtherWords(english: string, own: string | undefined, typed: string): boolean {
  const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  return own !== undefined && own !== english && plain(own).includes(plain(typed));
}

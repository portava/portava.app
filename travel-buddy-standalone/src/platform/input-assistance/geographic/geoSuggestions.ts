/**
 * Global Input Intelligence — Phase 2 (Geographic Core): the gateway ⇄ Place bridge.
 *
 * The existing `GlobalPlacePicker` is THE canonical picker across ~25 surfaces
 * and speaks the app's `Place` shape end-to-end (search → resolve → save). To
 * source suggestions from the P1 gateway (`POST /input-assistance/suggest`)
 * WITHOUT rewriting the picker, this module maps between the canonical
 * `InputSuggestion` projection (§8) and `Place`, additively:
 *
 *   - `suggestionToPlace`  — a gateway geographic suggestion → a `Place` the
 *     picker can render + resolve through its existing canonical pipeline.
 *   - `placeToSuggestion`  — a local `Place` (GPS / recent / popular / trip) →
 *     an `InputSuggestion`, so the SmartInput overlay can render local rows.
 *   - `assembleGeoZeroState` — the §14 zero-character default list (current
 *     location · recent · your trips · popular), deduped and ordered.
 *
 * Pure module — no React, no network — unit-testable under node:test.
 */
import type { Place, PlaceType } from '../../../lib/location/placeTypes.ts';
import type { InputSuggestion } from '../types/inputSuggestion.ts';
import type { AssistanceType, EntityType, InputContext } from '../types/inputContext.ts';
import { inputPolicyVersion } from '../contexts/inputContexts.ts';
import { foldForMatch } from '../services/queryNormalization.ts';
import { entityTypeForPlace } from './canonicalBinding.ts'; import { tr } from '../../../i18n/index.ts';

/** Map the Input Intelligence EntityType back to a Place `type` for the picker. */
function placeTypeForEntity(entityType: EntityType | undefined): PlaceType {
  switch (entityType) {
    case 'country':
      return 'country';
    case 'city':
      return 'city';
    case 'neighborhood':
      return 'neighborhood';
    default:
      return 'place';
  }
}

function clean(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return s.length > 0 ? s : null;
}

/** A stable, collision-resistant Place id for a gateway-sourced suggestion. */
function gatewayPlaceId(s: InputSuggestion): string {
  const basis = s.entityId ?? foldForMatch(s.label).replace(/\s+/g, '-') ?? s.id;
  return `gw-${basis || s.id}`;
}

function canonicalVenuePlace(suggestion: InputSuggestion, binding: Record<string, unknown>): Place | null {
  const venueId = typeof binding.venueId === 'string' ? clean(binding.venueId) : null;
  const name = typeof binding.venue === 'string' ? clean(binding.venue) : null;
  if (!venueId || !name || suggestion.entityId !== venueId || suggestion.entityType !== 'place'
    || suggestion.source !== 'canonical' || (binding.source != null && binding.source !== 'canonical')
    || !['entity', 'disambiguation'].includes(suggestion.type)
    || suggestion.locationPrecision != null || clean(suggestion.label) !== name) return null;
  const action = suggestion.action;
  if (action && (action.type !== 'open_entity' || action.entityType !== 'place' || action.entityId !== venueId)) return null;
  for (const field of ['city', 'country', 'countryCode', 'timezone']) {
    if (binding[field] != null && typeof binding[field] !== 'string') return null;
  }
  const lat = binding.lat ?? null;
  const lng = binding.lng ?? null;
  if ((lat != null || lng != null) && (typeof lat !== 'number' || !Number.isFinite(lat) || Math.abs(lat) > 90
    || typeof lng !== 'number' || !Number.isFinite(lng) || Math.abs(lng) > 180)) return null;
  const subtitle = clean(suggestion.subtitle);
  return {
    id: gatewayPlaceId(suggestion), type: 'place', name,
    displayName: subtitle && !foldForMatch(subtitle).includes(foldForMatch(name)) ? `${name}, ${subtitle}` : name,
    canonicalId: venueId, source: 'canonical', region: null, district: null,
    city: clean(binding.city as string | undefined), country: clean(binding.country as string | undefined),
    countryCode: clean(binding.countryCode as string | undefined), timezone: clean(binding.timezone as string | undefined),
    lat: lat as number | null, lng: lng as number | null,
    confidence: typeof suggestion.confidence === 'number' ? suggestion.confidence : undefined,
  };
}

/**
 * Map a gateway geographic `InputSuggestion` to a `Place`.
 *
 * If the suggestion carries a fully-formed Place in `structuredValue` (the
 * server may echo one), that is normalized and used directly. Otherwise a
 * minimal Place is built from the label/subtitle/entity fields. The canonical
 * id is carried onto `Place.canonicalId` when the suggestion is canonical, so a
 * subsequent `resolveCanonical` short-circuits. Returns null for a non-place
 * suggestion (no label, or an action/completion row).
 */
export function suggestionToPlace(s: InputSuggestion): Place | null {
  // An ACTION row (Open on map, Use approximate area, Add a new Gem, …) is not a
  // place, whatever its label or structured value says — as the docstring states.
  if (!s || !['entity', 'recent', 'personalized', 'disambiguation'].includes(s.type)
    || s.locationPrecision != null) return null;
  if (s.structuredValue && typeof s.structuredValue === 'object'
    && 'kind' in s.structuredValue && s.structuredValue.kind === 'approximate_area') return null;
  if (s.structuredValue && typeof s.structuredValue === 'object'
    && 'entityType' in s.structuredValue && s.structuredValue.entityType === 'venue') {
    return canonicalVenuePlace(s, s.structuredValue as Record<string, unknown>);
  }
  const sv = s.structuredValue as Partial<Place> | undefined;
  if (sv && typeof sv === 'object' && typeof sv.name === 'string' && sv.name.trim()) {
    // Trust an embedded Place but ensure the canonical id + a stable id survive.
    const canonicalId = clean(sv.canonicalId ?? null) ?? clean(s.entityId ?? null);
    return {
      ...(sv as Place),
      id: clean(sv.id) ?? gatewayPlaceId(s),
      canonicalId: canonicalId ?? null,
      source: sv.source ?? 'canonical',
    };
  }

  const label = clean(s.label);
  if (!label) return null;

  const type = placeTypeForEntity(s.entityType);
  const canonicalId = clean(s.entityId ?? null);
  const subtitle = clean(s.subtitle);
  // Only append the subtitle when it adds information (e.g. the country), never
  // when it already repeats the label.
  const displayName =
    subtitle && !foldForMatch(subtitle).includes(foldForMatch(label))
      ? `${label}, ${subtitle}`
      : label;

  return {
    id: gatewayPlaceId(s),
    type,
    name: label,
    displayName,
    country: null,
    countryCode: null,
    region: null,
    city: type === 'city' ? label : null,
    district: null,
    lat: null,
    lng: null,
    timezone: boundTimezone(s), // the zone the row's own city binding states, else null (census-trips wave 5 follow-up)
    source: 'canonical',
    canonicalId,
    confidence: typeof s.confidence === 'number' ? s.confidence : undefined,
  };
}

export interface PlaceToSuggestionOptions {
  source?: InputSuggestion['source'];
  reason?: string;
  assistanceType?: AssistanceType;
  /** Prefix to keep ids unique across zero-state sections (recent vs popular). */
  idPrefix?: string;
}

/**
 * Map a local `Place` to an `InputSuggestion` (§8) so the shared overlay can
 * render it. The full Place rides along in `structuredValue`, so selecting the
 * suggestion re-hydrates the exact Place for the picker's resolve pipeline.
 */
export function placeToSuggestion(
  place: Place,
  context: InputContext,
  opts: PlaceToSuggestionOptions = {},
): InputSuggestion {
  const label = (place.name ?? place.displayName ?? '').trim();
  return {
    id: opts.idPrefix ? `${opts.idPrefix}-${place.id}` : place.id,
    type: opts.assistanceType ?? 'entity',
    context,
    label,
    subtitle: place.displayName && place.displayName !== label ? place.displayName : undefined,
    replacementText: label,
    entityType: entityTypeForPlace(place.type),
    entityId: place.canonicalId ?? place.id,
    canonicalUri: place.canonicalId ?? undefined,
    confidence: place.confidence,
    source: opts.source ?? 'canonical',
    reason: opts.reason,
    structuredValue: place,
    // What this client HOLDS, not what it was built against — a locally-built
    // geo row must not claim a policy version the authority never served it.
    policyVersion: inputPolicyVersion(),
  };
}

export interface GeoZeroStateInputs {
  /** The current-location Place (already reverse-geocoded), if available. */
  currentPlace?: Place | null;
  /** Device/session recent selections, most-recent first. */
  recents?: Place[];
  /** Current/upcoming trip destinations (§53 context relevance). */
  tripPlaces?: { place: Place; label?: string }[];
  /** Popular-on-Portava fallback. */
  popular?: Place[];
  /** Cap on total rows (default 12). */
  limit?: number;
}

/**
 * §14 — assemble the zero-character default list for a geographic field, in
 * canonical order: current location → recents → your trips → popular. Deduped by
 * canonical id (or folded name) so a city that is both a recent and popular
 * appears once. Every row is a canonical `InputSuggestion` carrying its Place.
 */
export function assembleGeoZeroState(
  inputs: GeoZeroStateInputs,
  context: InputContext,
): InputSuggestion[] {
  const out: InputSuggestion[] = [];
  const seen = new Set<string>();

  const push = (
    place: Place | null | undefined,
    source: InputSuggestion['source'],
    reason: string,
    assistanceType: AssistanceType,
  ) => {
    if (!place) return;
    const key = foldForMatch(place.canonicalId ?? place.name ?? place.id);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(placeToSuggestion(place, context, { source, reason, assistanceType, idPrefix: source }));
  };

  push(inputs.currentPlace, 'local', tr('discovery.currentLocation'), 'personalized');
  for (const r of inputs.recents ?? []) push(r, 'recent', tr('discovery.recent'), 'recent');
  for (const t of inputs.tripPlaces ?? []) push(t.place, 'memory', t.label ?? tr('discovery.yourTrips'), 'personalized');
  for (const p of inputs.popular ?? []) push(p, 'canonical', tr('discovery.popularOnPortava'), 'entity');

  const limit = inputs.limit ?? 12;
  return out.slice(0, limit);
}

// ── PR-D2-9 (lead ruling 2026-10-08): the gateway's EMPTY-FIELD rows in the picker ──
//
// The shared picker rendered gateway rows only for a TYPED query, so the server's
// §14 zero-character answer for a geographic field — the viewer's current and
// upcoming Trip destinations, their saved places, the field's own recents — was
// fetched and never shown (census §42.24, §42.31). The picker now shows them on
// the empty field, in the order the server sent (§9 positions), grouped by why
// each row is there. Only these row types are zero-state rows; a typed answer
// still on screen (entity / disambiguation rows) never appears in the empty field.

/** The assistance types the server's zero-character answer is made of. */
export const ZERO_STATE_TYPES: ReadonlySet<string> = new Set(['recent', 'personalized']);

/** The picker section a zero-state row belongs to. */
export function zeroStateSectionLabel(s: InputSuggestion): string {
  if (s.reason === 'Current Trip' || s.reason === 'Upcoming Trip' || /:default:(?:active|upcoming)_trip:|:current:trip:/.test(s.id)) return tr('discovery.yourTrips2'); // the reason may come in the reader's language, the id does not change
  if (s.reason === 'Saved' || /:saved:place:/.test(s.id)) return tr('discovery.savedSection');
  return tr('discovery.suggestedForYou');
}

// ── §24/§36 "Use approximate area" (census G136): the action's value, read back ──
//
// `creation.ts#buildApproximateAreaRows` offers, on the Gem location field, one
// `set_structured_value` action per unambiguous canonical city: place the Gem by
// its AREA rather than an exact point. A consumer receives only the area: the
// city, its country and timezone. The centroid the binding carries is never
// returned here, so a consumer cannot turn the area back into a point.

/** What a consumer of "Use approximate area" receives. No coordinates, by design. */
export interface ApproximateAreaPick {
  cityId: string;
  city: string;
  country: string | null;
  countryCode: string | null;
  timezone: string | null;
}

/** The area an approximate-area action row names, or null for any other row. */
export function approximateAreaOf(s: InputSuggestion | null | undefined): ApproximateAreaPick | null {
  if (!s || s.type !== 'action') return null;
  const v = s.structuredValue as Record<string, unknown> | null | undefined;
  if (!v || typeof v !== 'object' || v.kind !== 'approximate_area') return null;
  const cityId = typeof v.cityId === 'string' ? v.cityId.trim() : '';
  const city = typeof v.city === 'string' ? v.city.trim() : '';
  if (!cityId || !city) return null;
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  return { cityId, city, country: str(v.country), countryCode: str(v.countryCode), timezone: str(v.timezone) };
}

// ── The time zone a gateway CITY row's own binding states (census-trips wave-5 follow-up, G109) ──
//
// A canonical city row arrives with `structuredValue: { entityType: 'city',
// cityId, city, country, countryCode, lat, lng, timezone }`: the server derives
// the zone from the canonical centroid (`cityBinding`, tz-lookup) or sends null.
// That binding is not an embedded Place (it has no `name`), so the row reaches
// the minimal builder above, which used to drop the zone. This reads it back,
// and nothing else:
//   - only for a CITY row bound to THAT city (`cityId` is the row's `entityId`);
//     a binding for another entity says nothing about this one;
//   - only a string shaped like an IANA zone name. A null, blank or malformed
//     value is null — never derived from the label, the subtitle or the phone.
// The binding's coordinates and country are not carried here: this follow-up
// was scoped to the zone, and the picker's canonical short-circuit means those
// still arrive null for a gateway city row (named in the census, not changed).
const IANA_ZONE = /^(?:UTC|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/;

function boundTimezone(s: InputSuggestion): string | null {
  if (s.entityType !== 'city') return null;
  const v = s.structuredValue as Record<string, unknown> | null | undefined;
  if (!v || typeof v !== 'object' || v.entityType !== 'city') return null;
  const cityId = typeof v.cityId === 'string' ? v.cityId.trim() : '';
  if (!cityId || cityId !== clean(s.entityId ?? null)) return null;
  const tz = typeof v.timezone === 'string' ? v.timezone.trim() : '';
  return IANA_ZONE.test(tz) ? tz : null;
}

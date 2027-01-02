/**
 * Pure API-row -> model mappers for passport stamps.
 * Kept free of side-effectful imports (supabase, fetch) so they can be
 * unit-tested in Node directly.
 */
import { savedFront, stampFront } from '../lib/cityStamps/personal.ts';
import type { StampDefinition, PassportStampNew } from './passportStamps.ts';
import type { PassportStamp, StampVerification } from '../types/models.ts';

/**
 * Stamp sources that constitute CANONICAL provenance (§12 / TABLE 16). A stamp
 * from one of these is a verified travel fact — the server issued it from a real
 * event, trip, contribution or partner, not from an editable profile field.
 */
const CANONICAL_VERIFIED_SOURCES = new Set([
  'system',
  'system_observed',
  'trip_derived',
  'event_verified',
  'contribution_earned',
  'buddy_derived',
  'partner_verified',
  'admin_issued',
]);

/** Sources that are a traveler's own claim — reported, never verified (§12). */
const SELF_REPORTED_SOURCES = new Set(['self_reported', 'self', 'profile', 'user', 'manual', 'manual_memory']);

const VERIFIED_LEVELS = new Set([
  'verified', 'gps', 'checkin', 'crew', 'safe_return', 'admin', 'community', 'host_verified', 'partner_verified',
]);

/**
 * Derive the §12 verification treatment from a stamp's provenance. Verified
 * requires canonical provenance (a genuine verification level OR a canonical
 * source); a self-reported source is 'reported'; anything else is 'decorative'
 * so a stamp with unknown provenance can never impersonate a verified one.
 */
export function deriveStampVerification(
  sourceType: string | null | undefined,
  verificationLevel: string | null | undefined,
): StampVerification {
  const src = (sourceType ?? '').trim().toLowerCase();
  const lvl = (verificationLevel ?? '').trim().toLowerCase();
  if (lvl === 'decorative' || src === 'decorative') return 'decorative';
  if (lvl === 'reported' || lvl === 'self_reported' || lvl === 'self') return 'reported';
  if (VERIFIED_LEVELS.has(lvl)) return 'verified';
  if (SELF_REPORTED_SOURCES.has(src)) return 'reported';
  if (lvl && lvl !== 'unverified') return 'decorative';
  if (CANONICAL_VERIFIED_SOURCES.has(src)) return 'verified';
  return 'decorative';
}

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  trip: 'Completed a trip', trips: 'Trip activity', trip_derived: 'Trip activity',
  plan: 'Joined a travel plan', host: 'Hosted an experience',
  safe_return: 'Safe Return', hidden_gem: 'Shared a hidden gem', hidden_gems: 'Shared a hidden gem',
  check_in: 'GPS check-in', checkin: 'GPS check-in', gps: 'GPS check-in',
  manual: 'Added manually', self_reported: 'Added manually',
  event: 'Event activity', events: 'Event activity', rent_buddy: 'Rent a Buddy activity',
  posts: 'Shared a post', place: 'Contributed to a place', follows: 'Community activity',
};

export function stampEarnedLabel(stamp: PassportStampNew): string {
  const slug = stamp.definition?.slug;
  if (slug === 'first_trip_created' || slug === 'trip_planner') return 'Planned a trip';
  if (slug === 'first_postcard') return 'Shared a postcard';
  if (stamp.sourceType === 'trips' && stamp.verificationLevel === 'verified') return 'Completed a trip';
  if (stamp.sourceType === 'posts' && stamp.city && stamp.verificationLevel === 'verified') return 'Shared a verified postcard';
  return SOURCE_LABELS[stamp.sourceType] ?? 'Awarded by Rumazi';
}

/**
 * Convert a v2 PassportStampNew into the legacy PassportStamp shape used by
 * older passport UI (stamp collection strip, full view, destination grouping).
 * Single source of truth — StampCard re-exports this as `toLegacy`.
 */
export function toLegacyStamp(s: PassportStampNew): PassportStamp {
  const label =
    s.titleOverride ?? s.definition?.name ?? s.city ?? s.country ?? s.stampType.replace(/_/g, ' ').toUpperCase();
  const kind = (
    s.stampType === 'city'        ? 'city'
    : s.stampType === 'plan'      ? 'plan'
    : s.stampType === 'hidden_gem'? 'gem'
    : s.stampType === 'safe_return'? 'safe'
    : s.stampType === 'host'      ? 'host'
    : ['safety', 'trust'].includes(s.definition?.category ?? s.stampType) ? 'safe'
    : s.definition?.category === 'rent_buddy' || s.stampType === 'rent_buddy' ? 'host'
    : ['social', 'community', 'trip', 'trips', 'events', 'event'].includes(s.definition?.category ?? s.stampType) ? 'plan'
    : 'city'
  ) as PassportStamp['kind'];
  const sub: string[] = [];
  if (s.city && s.country) sub.push(s.country);
  if (s.earnedAt) sub.push(new Date(s.earnedAt).getFullYear().toString());
  return {
    id: s.id,
    ...(s.city && !s.isRevoked ? frontFields(s) : {}),
    kind,
    artworkIconKey: ({ first_step: 'Footprints', trip_planner: 'Route', first_trip_created: 'Plane', first_post: 'MessageCircle', first_postcard: 'Image' } as Record<string, string>)[s.definition?.slug ?? s.stampType],
    rarity: s.definition?.rarity,
    label,
    sublabel: sub.join(' · ') || undefined,
    earnedAt: s.earnedAt,
    locked: s.isRevoked,
    verification: deriveStampVerification(s.sourceType, s.verificationLevel),
    universalArtworkUrl: s.definition?.universalArtworkUrl ?? s.activeArtworkUrl ?? undefined,
    ...(s.chipArtwork && s.chipArtwork.full === s.definition?.universalArtworkUrl
      ? { chipArtwork: s.chipArtwork } : {}),
    city: s.city ?? null,
    country: s.country ?? null,
  };
}

export function mapDefinition(d: any): StampDefinition | null {
  if (!d) return null;
  return {
    slug:        d.slug ?? '',
    name:        d.name ?? '',
    iconUrl:     d.icon_url ?? d.iconUrl ?? null,
    universalArtworkUrl: d.universal_artwork_url ?? d.universalArtworkUrl ?? null,
    rarity:      d.rarity ?? 'common',
    stampType:   d.stamp_type ?? d.stampType ?? 'city',
    category:    d.category ?? null,
    description: d.description ?? null,
  };
}

export function frontFields(raw: { personalStyle?: unknown; styleVersion?: unknown }) {
  const saved = savedFront(raw);
  if (saved) return saved;
  const style = stampFront(raw.personalStyle);
  return style ? { personalStyle: style } : {};
}

export function mapStamp(r: any): PassportStampNew {
  const def = mapDefinition(r.definition ?? r.stamp_definitions ?? null);
  return {
    id:                 r.id,
    ...(r.city && !(r.is_revoked ?? r.isRevoked) ? frontFields(r) : {}),
    stampDefinitionId:  r.stamp_definition_id ?? r.stampDefinitionId ?? null,
    definition:         def,
    stampType:          def?.stampType ?? r.stamp_type ?? r.stampType ?? 'city',
    country:            r.country ?? null,
    city:               r.city ?? null,
    neighborhood:       r.neighborhood ?? null,
    titleOverride:      r.title_override ?? r.titleOverride ?? null,
    placeId:            r.place_id ?? r.placeId ?? null,
    planId:             r.plan_id ?? r.planId ?? null,
    tripId:             r.trip_id ?? r.tripId ?? null,
    sourceType:         r.source_type ?? r.sourceType ?? '',
    verificationLevel:  (r.is_revoked ?? r.isRevoked) ? 'decorative' : r.verification_level ?? r.verificationLevel ?? 'unverified',
    visibility:         r.visibility ?? 'public',
    displayOnPassport:  r.display_on_passport ?? r.displayOnPassport ?? true,
    isRevoked:          r.is_revoked ?? r.isRevoked ?? false,
    earnedAt:           r.earned_at ?? r.earnedAt ?? new Date().toISOString(),
    createdAt:          r.created_at ?? r.createdAt ?? new Date().toISOString(),
    catalogId:          r.catalog_id ?? r.catalogId ?? null,
    // /stamps/me resolves this pair from one active version. Do not mix
    // aliases, infer equality from filenames, or discard signed query strings.
    ...(typeof r.activeArtworkUrl === 'string' && r.activeArtworkUrl.startsWith('https://')
      && r.activeArtworkUrl === def?.universalArtworkUrl
      && typeof r.thumbnailUrl === 'string' && r.thumbnailUrl.startsWith('https://')
      && r.thumbnailUrl !== r.activeArtworkUrl
      ? { chipArtwork: { full: r.activeArtworkUrl, thumb: r.thumbnailUrl } } : {}),
    // Active artwork URL sourced from joined catalog row or pre-fetched batch map
    activeArtworkUrl:   r.activeArtworkUrl ?? r.active_artwork_url ?? r.universal_stamp_catalog?.active_artwork_url ?? null,
    thumbnailUrl:       r.thumbnailUrl ?? r.thumbnail_url ?? r.universal_stamp_catalog?.thumbnail_url ?? null,
  };
}

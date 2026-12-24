/**
 * PlaceCategoryFallback — maps a place category string to a visual fallback
 * descriptor used by MediaFallback when no real image is available.
 *
 * This is the single source-of-truth for category fallback art across all
 * place surfaces (discovery cards, detail cards, map previews, sheets).
 */

export interface CategoryFallbackDescriptor {
  /** Emoji icon rendered in the fallback area. */
  emoji: string;
  /** Human-readable label shown below the emoji. */
  label: string;
  /** Hex accent colour used for the fallback background tint. */
  color: string;
}

const FALLBACKS: Record<string, CategoryFallbackDescriptor> = {
  food:        { emoji: '🍽️',  label: tr('discovery.foodDining'),  color: '#D4722A' },
  nightlife:   { emoji: '🎵',  label: tr('discovery.nightlife'),       color: '#7C3AED' },
  activities:  { emoji: '🏄',  label: tr('discovery.activities'),      color: '#2E7D5B' },
  events:      { emoji: '🎉',  label: tr('discovery.events'),          color: '#B45309' },
  beaches:     { emoji: '🏖️', label: tr('discovery.beach'),            color: '#0891B2' },
  transport:   { emoji: '🚌',  label: tr('discovery.transport'),       color: '#475569' },
  places:      { emoji: '🏛️', label: tr('discovery.places'),           color: '#0A6EBD' },
  for_you:     { emoji: '✨',  label: tr('discovery.forYou2'),         color: '#FF6B6B' },
  arts:        { emoji: '🎨',  label: tr('discovery.artsCulture'),  color: '#9333EA' },
  outdoors:    { emoji: '🌲',  label: tr('discovery.outdoors'),        color: '#16A34A' },
  shopping:    { emoji: '🛍️', label: tr('discovery.shopping'),         color: '#0369A1' },
  services:    { emoji: '⚙️',  label: tr('discovery.services'),        color: '#4B5563' },
  health:      { emoji: '💊',  label: tr('discovery.health'),          color: '#DC2626' },
  lodging:     { emoji: '🏨',  label: tr('discovery.lodging'),         color: '#B45309' },
  parks:       { emoji: '🌳',  label: tr('discovery.park'),            color: '#15803D' },
  museums:     { emoji: '🏺',  label: tr('discovery.museum'),          color: '#6D28D9' },
  landmarks:   { emoji: '🗿',  label: tr('discovery.landmark'),        color: '#1D4ED8' },
};

const DEFAULT: CategoryFallbackDescriptor = {
  emoji: '📍',
  label: tr('discovery.place'),
  color: '#6B7280',
};

/**
 * Returns the visual fallback descriptor for a given category string.
 * Always returns a valid descriptor — never throws or returns null.
 */
export function getPlaceCategoryFallback(category: string): CategoryFallbackDescriptor {
  return FALLBACKS[category?.toLowerCase?.()] ?? DEFAULT;
}

import { tr } from '../i18n/index.ts';

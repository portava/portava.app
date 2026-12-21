import type { SavedPlaceSummary } from '../services/savedPlaces.ts';
import type { DiscoveryPlace } from '../services/discovery.ts';

type PlaceKind = 'place' | 'hidden_gem';
const singleId = /^[a-zA-Z0-9_-]+$/;
const registryId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const mapId = /^(?:osm[/:])?(?:node|way|relation)\/\d+$/;

export function needsSavedPlaceKind(raw: string | null, kind?: PlaceKind): raw is string {
  return kind === undefined && typeof raw === 'string' && registryId.test(raw);
}

export function savedPlacePath(raw: string | null, kind?: PlaceKind, summary?: Pick<SavedPlaceSummary, 'placeId'> & Partial<Pick<SavedPlaceSummary, 'key'>>): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 512 || summary && summary.placeId !== raw) return null;
  if (kind === 'hidden_gem') return singleId.test(raw) ? '/gems/' + raw : null;
  // The registry key may be different from the original provider ID. The
  // collection reference can be a private surrogate and is never a page ID.
  if (summary?.key && registryId.test(summary.key)) return '/place/' + summary.key;
  const id = raw.startsWith('db/') ? raw.slice(3) : raw;
  if (!singleId.test(id) && !mapId.test(raw)) return null;
  const path = '/place/' + encodeURIComponent(id);
  // Keep personal labels and coordinates off the navigation stack. Read
  // fallback facts again from the current viewer's library at the destination.
  // A provider-only bookmark has no registry page, even after it has synced.
  return mapId.test(raw) || summary ? path + '?savedPlaceId=' + encodeURIComponent(raw) : path;
}

export function savedPlacePreview(id: string, raw: string, places: SavedPlaceSummary[]): DiscoveryPlace | null {
  if (!id || !raw || raw.length > 512 || (raw.startsWith('db/') ? raw.slice(3) : raw) !== id) return null;
  if (!singleId.test(id) && !mapId.test(raw)) return null;
  const matches = places.filter(p => p.placeId === raw);
  if (matches.length !== 1) return null;
  const place = matches[0]!;
  if (place.savedPlaceKind === 'hidden_gem' || !place.title.trim()) return null;
  const { latitude, longitude } = place;
  const coords = typeof latitude === 'number' && Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' && Math.abs(longitude) <= 180;
  return {
    id: raw, name: place.title, category: 'for_you', type: null, description: null, distanceKm: null,
    lat: coords ? latitude : null, lng: coords ? longitude : null, tags: [],
    address: [place.city, place.country].filter(Boolean).join(', ') || null,
    website: null, phone: null, openingHours: null, rating: null, isOpenNow: null,
  };
}

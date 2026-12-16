import { UpstreamUnavailableError } from './discoveryRefusal.js';

export interface DiscoveryGeocode {
  lat: number;
  lng: number;
  display: string;
}

export function withinCoordinateRange(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
}

export function discoveryGeocode(lat: unknown, lng: unknown, display: unknown): DiscoveryGeocode | null {
  if (!withinCoordinateRange(lat, 90) || !withinCoordinateRange(lng, 180) || typeof display !== 'string' || !display.trim()) return null;
  return { lat, lng, display };
}

/** Nominatim's search endpoint returns an empty array for a genuine miss. */
export function parseNominatimSearch(value: unknown): DiscoveryGeocode | null {
  if (Array.isArray(value)) {
    if (!value.length) return null;
    const first = value[0];
    if (first && typeof first === 'object') {
      const number = (raw: unknown) => typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
      const point = discoveryGeocode(number(first.lat), number(first.lon), first.display_name);
      if (point) return point;
    }
  }
  throw new UpstreamUnavailableError('nominatim', 'nominatim_invalid_response');
}

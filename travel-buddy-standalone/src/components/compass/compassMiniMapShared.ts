/**
 * Shared, platform-agnostic pieces of the Compass mini-map:
 * the pin point shape and the haversine distance helper used for
 * comparison-block distance deltas. Keeping these out of the .tsx files
 * means both the native and web siblings (and tests) import identical logic.
 */
import { formatDistance } from '../../i18n/index.ts';
export interface CompassMiniMapPoint {
  id: string;
  label: string;
  lat: number;
  lng: number;
}

export { haversineKm } from '../../utils/geoDistance.ts';

/** "850 m" under 1 km, otherwise "1.2 km" (one decimal under 10, whole above). */
export function formatDistanceKm(km: number): string {
  if (km < 1) return formatDistance(Math.round(km * 1000), 'm');
  if (km < 10) return formatDistance(km.toFixed(1), 'km');
  return formatDistance(Math.round(km), 'km');
}

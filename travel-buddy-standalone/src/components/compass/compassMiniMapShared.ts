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

const mercatorY = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);

/**
 * Centre and zoom at which every pin is whole inside a map of this size. `edge` is the room a pin
 * needs at the border. MapLibre draws the world 512 px wide at zoom 0.
 */
export function miniMapViewport(points: Array<{ lat: number; lng: number }>, size: { width: number; height: number }, edge = 22) {
  if (points.length === 0) return null;
  const xs = points.map((p) => p.lng / 360), ys = points.map((p) => mercatorY(p.lat));
  const x = [Math.min(...xs), Math.max(...xs)], y = [Math.min(...ys), Math.max(...ys)], middle = (y[0] + y[1]) / 2;
  const fit = (room: number, span: number) => Math.log2(Math.max(room - 2 * edge, 40) / 512 / Math.max(span, 1e-9));
  return {
    center: [(x[0] + x[1]) * 180, (Math.atan(Math.exp((0.5 - middle) * 2 * Math.PI)) * 360) / Math.PI - 90] as [number, number],
    // Never closer than a few streets: one pin, or pins side by side, still need surroundings.
    zoom: Math.max(0, Math.min(fit(size.width, x[1] - x[0]), fit(size.height, y[1] - y[0]), 13.5)),
  };
}

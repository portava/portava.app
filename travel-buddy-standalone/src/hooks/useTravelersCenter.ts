/**
 * Around what the map on Discover looks for travelers: where the camera stands, or before it has moved, where
 * the map opened. [lng, lat], the order of MapLibre.
 *
 * The map keeps its last camera centre. When the traveler's own position is withdrawn and the camera still
 * stands there, that centre is the withdrawn position. The search then goes on around where the map would open
 * without it, until the map is moved about 2 km away.
 */
import { useState } from 'react';

type Center = [number, number];
/** About 2 km, in degrees of latitude: the camera centre comes rounded to 1 km. */
const SAME_PLACE = 0.02;

export function useTravelersCenter(
  camera: Center | null, opensAt: Center | null, userLat: number | null | undefined, userLng: number | null | undefined,
): Center | null {
  const [self, setSelf] = useState<{ lat: number; lng: number } | null>(null);
  const known = userLat != null && userLng != null && Number.isFinite(userLat) && Number.isFinite(userLng);
  if (known && (self?.lat !== userLat || self.lng !== userLng)) setSelf({ lat: userLat, lng: userLng });

  const withdrawn = !known && self !== null && camera !== null
    && Math.hypot(camera[1] - self.lat, (camera[0] - self.lng) * Math.cos((self.lat * Math.PI) / 180)) < SAME_PLACE;
  return (withdrawn ? null : camera) ?? opensAt;
}

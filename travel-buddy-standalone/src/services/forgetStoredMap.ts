/**
 * What this phone does with the map's stored copies when the viewer sent a place away for good.
 *
 * The map draws a stored copy before the server has answered, and for up to an hour without it. Such a copy can still hold
 * the place, perhaps as another row of it, so it cannot be picked out: the copies of that account go, and the next answer
 * stores a new one. Call this only after the server took the dismissal, and before the scope moves, as in accessRevocation.ts.
 */
import { mapCache } from '../features/map/cache/mapCache.ts';
import type { DiscoveryViewerKey } from './discoveryViewerScope.ts';

let times = 0;
/** How often that happened. An answer that was asked for before the last time is drawn and not stored: it can hold the place. */
export const storedMapForgotten = (): number => times;

/** `viewer`: who sent it away. Somebody else can have signed in since. */
export function forgetStoredMap(viewer: DiscoveryViewerKey | undefined): void {
  times += 1;
  void mapCache.forgetPlaceIntel(viewer?.startsWith('u:') ? viewer.slice(2) : null).catch(() => {});
}

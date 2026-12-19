/**
 * accessRevocation — what this device does when the viewer gives up access to
 * a person: a block, a mute, an unfollow or an unfriend the server accepted.
 *
 * `invalidateDiscoveryCaches()` retires what is in MEMORY. The map, the
 * offline media library and the Wall's first page also keep copies on the DEVICE, and those are read back
 * precisely when the server cannot be asked again: offline, after a relaunch.
 * So the copies are removed here, when the device learns of the change, and not
 * the next time a screen that uses them happens to open.
 *
 * Call this ONLY after the server accepted the change. A refused or lost write
 * is not a revocation, and an offline device that has received no signal keeps
 * its labelled copies. Removals start in call order, before the scope moves, so
 * a screen reading again under the new scope waits behind them.
 */
import { getMediaCache } from './media/mediaCache.ts';
import { mapCache } from '../features/map/cache/mapCache.ts';
import { forgetLocalPerson } from '../platform/input-assistance/services/localZeroState.ts';
import { forgetWallPerson } from '../features/wall/services/wallFirstPageAccess.ts';
import { currentDiscoveryScope, invalidateDiscoveryCaches } from './discoveryViewerScope.ts';

/** `blocked`: the person is gone from search too, so the viewer's own picks of them go as well. */
export function noteAccessReduced(userId: string, { blocked = false } = {}): void {
  const viewer = currentDiscoveryScope().viewer;
  const accountId = viewer?.startsWith('u:') ? viewer.slice(2) : null;
  void mapCache.forgetPlaceIntel(accountId).catch(() => {});
  void getMediaCache().then((cache) => cache.forgetPerson(userId, accountId)).catch(() => {});
  void forgetWallPerson(userId).catch(() => {});
  if (blocked) forgetLocalPerson(userId);
  invalidateDiscoveryCaches();
}

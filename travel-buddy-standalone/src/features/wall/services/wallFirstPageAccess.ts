/**
 * Who a saved Wall first page belongs to, and taking one person out of it.
 *
 * Apart from wallPrefetch so the block, mute and unfollow services can call it
 * without loading the Wall's image and API modules.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { currentDiscoveryScope } from '../../../services/discoveryViewerScope.ts';

const PREFIX = 'wall:firstpage:';

/** The account a page saved now is for. Null until the app has said who is signed in. */
export function wallPageOwner(): string | null {
  return currentDiscoveryScope().viewer ?? null;
}

/**
 * The viewer gave up access to `userId`: drop every saved item that names them.
 * An item that names no author cannot be shown to be somebody else's, so it goes
 * too; the next successful load puts back what is still allowed.
 */
export async function forgetWallPerson(userId: string): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX));
  for (const key of keys) {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) continue;
    let page: { items?: unknown } | null = null;
    try { page = JSON.parse(raw); } catch { /* unreadable: removed below */ }
    const items = Array.isArray(page?.items) ? page.items : [];
    const kept = items.filter((i) => i?.actor?.id && !JSON.stringify(i).includes(userId));
    if (kept.length === 0) await AsyncStorage.removeItem(key);
    else if (kept.length < items.length) await AsyncStorage.setItem(key, JSON.stringify({ ...page, items: kept }));
  }
}

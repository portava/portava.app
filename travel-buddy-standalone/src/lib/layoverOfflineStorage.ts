import AsyncStorage from '@react-native-async-storage/async-storage';
import { currentDiscoveryScope } from '../services/discoveryViewerScope.ts';
/** All device-only Layover cache families; session UUIDs are not account isolation. */
const PRIVATE_LAYOVER_PREFIXES = ['layover.plan.v1:', 'layover.deadline.v1:', 'layover.crewProximity.v1:', 'layover.return-route.v1.', 'layover.experience.v1:', 'layover.answerSeen.v1:', 'layover.disruption.v1:', 'layover.returnRemindersArrived.v1:'] as const;
/**
 * That a share may run. Erased at sign-out and when another account signs in, not for whoever is refused one layover: they
 * may still be sharing there and need the Stop. Nor for the account that a record names, when the first answer about the
 * session was "nobody" because the refresh failed, and this account is known only now.
 */
const UNTIL_SIGN_OUT = 'layover.mayShare.v1:';
let accountRevision = 0;
/** Capture before starting a request. Sign-out invalidates pending writes before the first storage await. */
export function layoverAccountRevision() { return accountRevision; }

let erasing: Promise<unknown> = Promise.resolve();
/**
 * One of the copies above, once nothing is being erased any more. The layover's page starts again as soon as the account
 * changes, which is before the storage has answered: without a connection it showed the earlier person's return time.
 */
export async function readLayoverCopy(key: string): Promise<string | null> {
  await erasing;
  return AsyncStorage.getItem(key);
}

export function clearLayoverOfflineStorage(sessionId?: string): Promise<boolean> {
  if (sessionId === undefined) accountRevision++;
  const done = erase(sessionId);
  erasing = Promise.all([erasing, done]);
  return done;
}
async function erase(sessionId?: string): Promise<boolean> {
  const { viewer } = currentDiscoveryScope(); // SessionContext has set it: the account that signed in, or nobody, whom no record names
  try {
    if (sessionId !== undefined) {
      await AsyncStorage.multiRemove(PRIVATE_LAYOVER_PREFIXES.map(prefix => prefix + sessionId));
      return true;
    }
    const all = await AsyncStorage.getAllKeys(), keys = all.filter(key => PRIVATE_LAYOVER_PREFIXES.some(prefix => key.startsWith(prefix)));
    for (const key of all) if (key.startsWith(UNTIL_SIGN_OUT) && await accountOf(key) !== viewer) keys.push(key);
    if (keys.length) await AsyncStorage.multiRemove(keys);
    return true;
  } catch { return false; }
}

/** Null when it cannot be read, so that such a record goes. */
async function accountOf(key: string): Promise<unknown> {
  try { return (JSON.parse(await AsyncStorage.getItem(key) ?? 'null') as { account?: unknown } | null)?.account ?? null; } catch { return null; }
}

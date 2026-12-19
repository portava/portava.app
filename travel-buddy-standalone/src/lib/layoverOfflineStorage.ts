import AsyncStorage from '@react-native-async-storage/async-storage';
/** All device-only Layover cache families; session UUIDs are not account isolation. */
const PRIVATE_LAYOVER_PREFIXES = ['layover.plan.v1:', 'layover.deadline.v1:', 'layover.crewProximity.v1:', 'layover.return-route.v1.', 'layover.experience.v1:', 'layover.answerSeen.v1:', 'layover.disruption.v1:'] as const;
let accountRevision = 0;
/** Capture before starting a request. Sign-out invalidates pending writes before the first storage await. */
export function layoverAccountRevision() { return accountRevision; }

export async function clearLayoverOfflineStorage(sessionId?: string): Promise<boolean> {
  if (sessionId === undefined) accountRevision++;
  try {
    if (sessionId !== undefined) {
      await AsyncStorage.multiRemove(PRIVATE_LAYOVER_PREFIXES.map(prefix => prefix + sessionId));
      return true;
    }
    const keys = (await AsyncStorage.getAllKeys()).filter(key => PRIVATE_LAYOVER_PREFIXES.some(prefix => key.startsWith(prefix)));
    if (keys.length) await AsyncStorage.multiRemove(keys);
    return true;
  } catch { return false; }
}

import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearLayoverOfflineStorage } from '../layoverOfflineStorage.ts';
import { cacheMayShare, readMayShareMs } from '../layoverPlanCache.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

afterEach(() => { _resetDiscoveryViewerScopeForTests(); });
test('sign-out cleanup removes every Layover cache family while preserving unrelated device settings', async () => {
  await AsyncStorage.clear();
  const keys = ['layover.plan.v1:s', 'layover.deadline.v1:s', 'layover.crewProximity.v1:s', 'layover.return-route.v1.s', 'layover.experience.v1:s', 'layover.answerSeen.v1:s', 'layover.disruption.v1:s', 'layover.returnRemindersArrived.v1:s', 'layover.mayShare.v1:s'];
  await AsyncStorage.multiSet([...keys.map(k => [k, 'private'] as [string, string]), ['theme', 'dark'], ['layover.plan.v10:future', 'not this version']]);
  expect(await clearLayoverOfflineStorage()).toBe(true);
  expect(await AsyncStorage.getAllKeys()).toEqual(expect.arrayContaining(['theme', 'layover.plan.v10:future']));
  for (const key of keys) expect(await AsyncStorage.getItem(key)).toBeNull();
});

test('that a share may run is kept for the account that signs in after "nobody", and goes at sign-out and for another account', async () => {
  const mine = async () => (await readMayShareMs('u:me', 's')) > 0;
  /** As SessionContext does it: the account first, then the clearing. */
  const auth = async (uid: string | null) => { setDiscoveryViewerFromSession(uid); expect(await clearLayoverOfflineStorage()).toBe(true); };
  const start = async () => {
    await AsyncStorage.clear();
    await cacheMayShare('u:me', 's', Date.now() + 3_600_000, () => true);
    await AsyncStorage.multiSet([['layover.plan.v1:s', 'private'], ['layover.mayShare.v1:broken', '{']]);
    setDiscoveryViewerFromSession(null);
  };
  await start();
  await auth('me');
  expect(await mine()).toBe(true);
  expect(await AsyncStorage.getAllKeys()).toEqual(['layover.mayShare.v1:s']);
  await auth(null);
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
  await start();
  await auth('other');
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
});

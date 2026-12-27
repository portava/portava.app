/** After a login has ended, its alerts no longer ring here and the pages no longer say that they do. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { dropAlertsOfEndedLogin } from '../endedLoginAlerts.ts';
import { EVENT_ALERTS_KEY, eventAlertHere } from '../eventReminderAlerts.ts';
import { cancelAlertsOf, clearShownAlertsOf, getScheduledNotificationIds } from '../safeNotifications.ts';
import { TRIP_ALERTS_KEY } from '../../features/trips/sharedContent/tripSharedContent.ts';

jest.mock('../safeNotifications.ts', () => ({ ...jest.requireActual('../safeNotifications.ts'), cancelAlertsOf: jest.fn(), clearShownAlertsOf: jest.fn(async () => undefined), getScheduledNotificationIds: jest.fn(async () => null) }));
const cancel = jest.mocked(cancelAlertsOf), held = jest.mocked(getScheduledNotificationIds);

beforeEach(async () => {
  await AsyncStorage.setItem(EVENT_ALERTS_KEY, JSON.stringify({ event1: { id: 'a', startsAt: 'x' }, event2: { id: 'b', startsAt: 'x' } }));
  await AsyncStorage.setItem(TRIP_ALERTS_KEY, JSON.stringify({ trip1: 'c' }));
});

it('forgets exactly the alerts that were taken back', async () => {
  cancel.mockResolvedValue(new Set(['a', 'c']));
  await dropAlertsOfEndedLogin('me');
  expect(cancel).toHaveBeenCalledWith('me');
  expect(clearShownAlertsOf).toHaveBeenCalledWith('me');
  expect([await eventAlertHere('event1'), await eventAlertHere('event2')]).toEqual([false, true]);
  expect(await AsyncStorage.getItem(TRIP_ALERTS_KEY)).toBe('{}');
});

it('forgets the return time of a layover once none of its alerts rings here any more', async () => {
  const record = (...ids: string[]) => JSON.stringify({ version: 1, hardReturnTime: '2026-12-27T14:50:00Z', ids });
  const all: Array<[string, string]> = [['taken-back', record('a', 'c')], ['one-had-rung', record('rung', 'a')], ['one-still-rings', record('a', 'x')], ['somebody-else', record('y')]];
  await AsyncStorage.multiSet(all.map(([id, value]) => [`layover.returnAlerts.v1:${id}`, value]));
  const left = async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith('layover.')).map(key => key.split(':')[1]).sort();
  cancel.mockResolvedValue(new Set(['a', 'c']));
  held.mockResolvedValueOnce(null); // the phone does not say: a page must still be able to take back what rings
  await dropAlertsOfEndedLogin('me');
  expect(await left()).toEqual(['one-had-rung', 'one-still-rings', 'somebody-else', 'taken-back']);
  held.mockResolvedValueOnce(new Set(['x', 'y']));
  await dropAlertsOfEndedLogin('me');
  expect(await left()).toEqual(['one-still-rings', 'somebody-else']);
});

it('an unreadable list does not stop the other one', async () => {
  await AsyncStorage.setItem(EVENT_ALERTS_KEY, 'not json');
  cancel.mockResolvedValue(new Set(['c']));
  await dropAlertsOfEndedLogin('me');
  expect(await AsyncStorage.getItem(TRIP_ALERTS_KEY)).toBe('{}');
});

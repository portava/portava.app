/** After a login has ended, its alerts no longer ring here and the pages no longer say that they do. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { dropAlertsOfEndedLogin } from '../endedLoginAlerts.ts';
import { EVENT_ALERTS_KEY, eventAlertHere } from '../eventReminderAlerts.ts';
import { cancelAlertsOf, clearShownAlertsOf } from '../safeNotifications.ts';
import { TRIP_ALERTS_KEY } from '../../features/trips/sharedContent/tripSharedContent.ts';

jest.mock('../safeNotifications.ts', () => ({ ...jest.requireActual('../safeNotifications.ts'), cancelAlertsOf: jest.fn(), clearShownAlertsOf: jest.fn(async () => undefined) }));
const cancel = jest.mocked(cancelAlertsOf);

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

it('an unreadable list does not stop the other one', async () => {
  await AsyncStorage.setItem(EVENT_ALERTS_KEY, 'not json');
  cancel.mockResolvedValue(new Set(['c']));
  await dropAlertsOfEndedLogin('me');
  expect(await AsyncStorage.getItem(TRIP_ALERTS_KEY)).toBe('{}');
});

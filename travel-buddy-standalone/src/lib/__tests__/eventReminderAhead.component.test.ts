/** A reminder goes with its event: called off it no longer rings, moved it rings as long before the new start. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { reminderAhead } from '../eventReminderAhead.ts';
import { eventAlertHere, keepEventAlert, startInAlert } from '../eventReminderAlerts.ts';
import { cancelScheduledNotification, scheduleLocalNotificationAt } from '../safeNotifications.ts';
import { deleteEventReminder, updateEventReminder, type EventReminder } from '../../services/events.ts';

jest.mock('../safeNotifications.ts', () => ({ ...jest.requireActual('../safeNotifications.ts'), cancelScheduledNotification: jest.fn(async () => undefined), scheduleLocalNotificationAt: jest.fn() }));
jest.mock('../../services/events.ts', () => ({ ...jest.requireActual('../../services/events.ts'), updateEventReminder: jest.fn(), deleteEventReminder: jest.fn(async () => ({ ok: true })) }));

const HOUR = 3_600_000, START = '2099-01-10T19:00:00.000Z', LATER = '2099-01-11T20:00:00.000Z', ALERT = { title: 'Jazz' };
const row = (id: string, remindAt: string, sent = false) => ({ id, eventId: 'e', userId: 'me', remindAt, note: null, sent, createdAt: START }) as EventReminder;
const before = (hours: number, start = START) => new Date(Date.parse(start) - hours * HOUR).toISOString();
const event = (startsAt: string | null, state = 'open') => ({ id: 'e', startsAt, state }) as Parameters<typeof reminderAhead>[0];

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  let n = 0;
  jest.mocked(scheduleLocalNotificationAt).mockImplementation(async () => `alert${++n}`);
  jest.mocked(updateEventReminder).mockResolvedValue({ ok: true });
  await keepEventAlert('r', new Date(before(1)), ALERT, START);
  jest.mocked(scheduleLocalNotificationAt).mockClear();
});

it('counts only one that lies ahead: not one that has rung, nor one that was sent', async () => {
  const over = row('old', '2020-01-01T00:00:00Z');
  expect(await reminderAhead(event(START), [over, row('x', before(2), true)], ALERT)).toBeNull();
  expect((await reminderAhead(event(START), [over, row('r', before(1))], ALERT))?.id).toBe('r');
  expect(scheduleLocalNotificationAt).not.toHaveBeenCalled();
  expect(await eventAlertHere('r')).toBe(true);
});

it('moved: rings as long before the new start, here and in the list', async () => {
  const next = await reminderAhead(event(LATER), [row('r', before(1))], ALERT);
  expect(next?.remindAt).toBe(before(1, LATER));
  expect(updateEventReminder).toHaveBeenCalledWith('e', 'r', before(1, LATER));
  expect(cancelScheduledNotification).toHaveBeenCalledWith('alert1');
  expect(jest.mocked(scheduleLocalNotificationAt).mock.calls).toEqual([[new Date(before(1, LATER)), ALERT]]);
  expect(await startInAlert('r')).toBe(LATER);
});

it('moved, and the list did not take it: rings at the right hour, and the next visit tells the list again', async () => {
  jest.mocked(updateEventReminder).mockResolvedValue({ ok: false });
  await reminderAhead(event(LATER), [row('r', before(1))], ALERT);
  expect(await startInAlert('r')).toBe(START);
  jest.mocked(updateEventReminder).mockResolvedValue({ ok: true });
  expect((await reminderAhead(event(LATER), [row('r', before(1))], ALERT))?.remindAt).toBe(before(1, LATER));
  expect(updateEventReminder).toHaveBeenCalledTimes(2);
  expect(await startInAlert('r')).toBe(LATER);
  expect(cancelScheduledNotification).toHaveBeenCalledTimes(2); // never two alerts for one reminder
});

it('moved so near that the reminder would have been in the past: it is gone', async () => {
  const soon = new Date(Date.now() + 0.5 * HOUR).toISOString();
  expect(await reminderAhead(event(soon), [row('r', before(1))], ALERT)).toBeNull();
  expect([await eventAlertHere('r'), jest.mocked(deleteEventReminder).mock.calls]).toEqual([false, [['e', 'r']]]);
});

it.each([['called off', event(START, 'cancelled')], ['archived', event(START, 'archived')], ['without a date', event(null)]])('%s: nothing rings', async (_name, off) => {
  expect(await reminderAhead(off, [row('r', before(1))], ALERT)).toBeNull();
  expect([await eventAlertHere('r'), jest.mocked(cancelScheduledNotification).mock.calls]).toEqual([false, [['alert1']]]);
});

it('one that rings on another phone stays as it is', async () => {
  expect(await reminderAhead(event(LATER), [row('other', before(1))], ALERT)).toEqual(row('other', before(1)));
  expect(updateEventReminder).not.toHaveBeenCalled();
});

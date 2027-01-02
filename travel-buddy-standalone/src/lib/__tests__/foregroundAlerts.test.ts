import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { forgetShownAlerts, isQuietNow, mayShowInApp, mustBeHeard, phoneAlertBehavior, setOpenPage, SOUND_ONLY } from '../foregroundAlerts.ts';

beforeEach(() => { forgetShownAlerts(); setOpenPage('/'); });

const notice = { id: 'n1', eventType: 'trip.invited', actionUrl: '/trip/t1' };
const push = { notificationId: 'n1', eventType: 'trip.invited', actionUrl: '/trip/t1' };
const banner = (data: Record<string, unknown> | null) => phoneAlertBehavior(data).shouldShowBanner;

test('a notice told by the stream and by push is shown once, whichever comes first', () => {
  assert.equal(mayShowInApp(notice), true);
  assert.deepEqual(phoneAlertBehavior(push), { shouldShowBanner: false, shouldPlaySound: false, shouldSetBadge: false, shouldShowList: false });
  forgetShownAlerts();
  assert.deepEqual(phoneAlertBehavior(push), { shouldShowBanner: true, shouldPlaySound: true, shouldSetBadge: false, shouldShowList: true });
  assert.equal(mayShowInApp(notice), false);
});

test('two different notices are both shown', () => {
  assert.equal(mayShowInApp(notice), true);
  assert.equal(banner({ ...push, notificationId: 'n2' }), true);
});

test('a reminder set on this phone names no notice: it always rings', () => {
  for (const data of [null, {}, { reminderId: 'rem_1', actionUrl: '/reminders/rem_1' }]) {
    assert.equal(banner(data), true);
    assert.equal(banner(data), true);
  }
});

test('a message for the conversation on the screen is not announced on top of it', () => {
  const message = { eventType: 'telegraph.message', actionUrl: '/messages/th1' };
  setOpenPage('/messages/th1');
  assert.equal(mayShowInApp({ id: 'm1', ...message }), false);
  assert.equal(banner({ notificationId: 'm2', ...message }), false);
  setOpenPage('/messages/th2');
  assert.equal(mayShowInApp({ id: 'm3', ...message }), true);
  assert.equal(banner({ notificationId: 'm4', ...message }), true);
});

test('a call for help in that conversation rings, also when only the push says that it is one', () => {
  setOpenPage('/messages/th1');
  const message = { eventType: 'telegraph.message', actionUrl: '/messages/th1' };
  assert.equal(mayShowInApp({ id: 'h1', ...message }), false);
  assert.equal(banner({ notificationId: 'h1', cause: 'SAFETY', ...message }), true);
  assert.equal(banner({ notificationId: 'm1', cause: 'MESSAGE', ...message }), false);
});

test('a call or a safety alert is announced even in that conversation, and an invitation on its own page', () => {
  setOpenPage('/messages/th1');
  assert.equal(banner({ notificationId: 'c1', eventType: 'call.incoming', actionUrl: '/messages/th1' }), true);
  assert.equal(banner({ notificationId: 's1', eventType: 'safe_return.missed', actionUrl: '/messages/th1' }), true);
  setOpenPage('/trip/t1');
  assert.equal(mayShowInApp(notice), true);
});

test('the stream says that a message is a call for help: it is shown in its own conversation, and its push is not a second one', () => {
  setOpenPage('/messages/th1');
  const message = { eventType: 'telegraph.message', actionUrl: '/messages/th1' };
  assert.equal(mayShowInApp({ id: 'h2', ...message, metadata: { cause: 'SAFETY' } }), true);
  assert.equal(banner({ notificationId: 'h2', cause: 'SAFETY', ...message }), false);
});

test('an alert that the app posts for its sound is heard every time and shows nothing', () => {
  for (let ring = 0; ring < 2; ring++) {
    assert.deepEqual(phoneAlertBehavior({ [SOUND_ONLY]: true }), { shouldShowBanner: false, shouldPlaySound: true, shouldSetBadge: false, shouldShowList: false });
  }
});

test('heard is what is urgent and what somebody writes who asks for help, not every notice', () => {
  assert.equal(mustBeHeard({ priority: 'urgent', metadata: {} }), true);
  assert.equal(mustBeHeard({ priority: 'important', metadata: { cause: 'SAFETY' } }), true);
  assert.equal(mustBeHeard({ priority: 'important', metadata: {} }), false);
  assert.equal(mustBeHeard({ priority: 'normal', metadata: { cause: 'MESSAGE' } }), false);
});

test('quiet hours: past midnight, within a day, switched off, in the saved zone and by the clock of the phone', () => {
  const night = { quietHoursEnabled: true, quietStart: '22:00', quietEnd: '07:00:00', timezone: 'Asia/Bangkok' }; // seven hours ahead
  const quiet = (prefs: Parameters<typeof isQuietNow>[0], utc: string) => isQuietNow(prefs, new Date(`2026-12-24T${utc}:00Z`));
  assert.deepEqual(['14:59', '15:00', '17:00', '23:59', '00:00', '05:00'].map((utc) => quiet(night, utc)), [false, true, true, true, false, false]);
  const noon = { ...night, quietStart: '12:00', quietEnd: '14:00' };
  assert.deepEqual(['04:59', '05:00', '06:59', '07:00'].map((utc) => quiet(noon, utc)), [false, true, true, false]);
  // The same time twice is the whole day, as for a push (NotificationPreferenceService.isQuietHour).
  const always = { ...night, quietStart: '22:00', quietEnd: '22:00:00' };
  assert.deepEqual(['14:59', '15:00', '15:01', '03:00'].map((utc) => quiet(always, utc)), [true, true, true, true]);
  assert.equal(quiet({ ...night, quietHoursEnabled: false }, '17:00'), false);
  assert.equal(quiet(null, '17:00'), false);
  const here = { ...night, timezone: null };
  assert.deepEqual([isQuietNow(here, new Date(2026, 11, 24, 23, 30)), isQuietNow(here, new Date(2026, 11, 24, 12, 0))], [true, false]);
});

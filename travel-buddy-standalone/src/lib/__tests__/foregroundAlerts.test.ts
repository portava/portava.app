import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { forgetShownAlerts, mayShowInApp, phoneAlertBehavior, setOpenPage } from '../foregroundAlerts.ts';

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

test('a call for help in that conversation rings: the stream cannot tell it from a message, the push can', () => {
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

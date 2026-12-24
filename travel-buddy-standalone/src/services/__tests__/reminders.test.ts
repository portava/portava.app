/**
 * Reminders service — local repository CRUD, snooze/complete/reopen, and
 * notification-id lifecycle (schedule-on-create, cancel-on-delete/complete,
 * cancel+reschedule on edit/snooze — never an orphaned notification id).
 *
 * The real notification scheduler (safeNotifications.ts) statically imports
 * 'react-native', which cannot load under node:test — _setTestNotifier swaps
 * in an in-memory fake so this file never touches that import at all.
 */
import { _setTestAccountId } from '../accountId.ts';
import { speaking } from '../../i18n/testing/speaking.ts';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  createReminder, editReminder, snoozeReminder, completeReminder, reopenReminder,
  deleteReminder, getReminder, loadReminders, reconcileReminderNotifications, _setTestNotifier,
  type StorageLike, type NotifierLike,
} from '../reminders.ts';

// ── Fakes ────────────────────────────────────────────────────────────────────

function makeFakeStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    async getItem(key) { return map.has(key) ? map.get(key)! : null; },
    async setItem(key, value) { map.set(key, value); },
    async removeItem(key) { map.delete(key); },
  };
}

function makeFakeNotifier() {
  let counter = 0;
  const scheduled = new Map<string, string>();
  const notifier: NotifierLike = {
    async pending() { return new Map(scheduled); },
    async scheduleAt(date, content) {
      if (date.getTime() <= Date.now()) return null;
      const id = `notif_${++counter}`;
      scheduled.set(id, String(content.data?.reminderId));
      return id;
    },
    async cancel(id) {
      if (id) scheduled.delete(id);
    },
  };
  return { notifier, scheduled };
}

const FUTURE = new Date(Date.now() + 60 * 60_000).toISOString(); // +1h
const FUTURE_2 = new Date(Date.now() + 2 * 60 * 60_000).toISOString(); // +2h

describe('reminders service', () => {
  let storage: StorageLike;
  let fake: ReturnType<typeof makeFakeNotifier>;

  beforeEach(() => {
    storage = makeFakeStorage();
    fake = makeFakeNotifier();
    _setTestAccountId('owner');
    _setTestNotifier(fake.notifier);
  });

  afterEach(() => {
    _setTestAccountId(undefined);
    _setTestNotifier(null);
  });

  it('creates a reminder, schedules one notification, and persists it', async () => {
    const r = await createReminder({
      title: 'Pack bags', remindAt: FUTURE, targetType: 'custom',
    }, storage);
    assert.equal(r.title, 'Pack bags');
    assert.equal(r.status, 'upcoming');
    assert.ok(r.notificationId);
    assert.equal(fake.scheduled.size, 1);

    const all = await loadReminders(storage);
    assert.equal(all.length, 1);
    assert.equal(all[0].id, r.id);
  });

  it('shows only the word for a reminder on the phone, in the language of the app, and nothing of what it says', async () => {
    for (const [locale, word] of [['en', 'Reminder'], ['vi', 'Lời nhắc'], ['ar', 'تذكير']] as const) {
      const shown: unknown[] = [];
      _setTestNotifier({ ...fake.notifier, scheduleAt: async (date, content) => { shown.push([content.title, content.body]); return fake.notifier.scheduleAt(date, content); } });
      await speaking(locale, () => createReminder({ title: 'Pack bags', note: 'The passport too', remindAt: FUTURE, targetType: 'custom' }, storage));
      assert.deepEqual(shown, [[word, undefined]]);
    }
  });

  it('keeps the saved target kind across edits and reopening without tagging other targets', async () => {
    const gem = await createReminder({ title: 'Hill', targetId: 'g1', remindAt: FUTURE,
      targetType: 'saved_place', savedPlaceKind: 'hidden_gem' }, storage);
    await editReminder(gem.id, { title: 'Hill at sunset' }, storage);
    assert.equal((await getReminder(gem.id, storage))?.savedPlaceKind, 'hidden_gem');
    const trip = await createReminder({ title: 'Flight', targetId: 't1', remindAt: FUTURE,
      targetType: 'trip', savedPlaceKind: 'hidden_gem' }, storage);
    assert.equal((await getReminder(trip.id, storage))?.savedPlaceKind, undefined);
  });

  it('rejects a plan_item reminder without a tripId — TripPlanItem has no standalone lookup', async () => {
    await assert.rejects(
      () => createReminder({ title: 'x', remindAt: FUTURE, targetType: 'plan_item', targetId: 'item1' }, storage),
      /tripId/,
    );
  });

  it('stores tripId for plan_item and null tripId for every other target type', async () => {
    const planItem = await createReminder({
      title: 'Dinner reservation', remindAt: FUTURE, targetType: 'plan_item', targetId: 'item1', tripId: 'trip1',
    }, storage);
    assert.equal(planItem.tripId, 'trip1');

    const trip = await createReminder({
      title: 'Trip', remindAt: FUTURE, targetType: 'trip', targetId: 'trip1',
    }, storage);
    assert.equal(trip.tripId, null);

    const custom = await createReminder({ title: 'Custom', remindAt: FUTURE, targetType: 'custom' }, storage);
    assert.equal(custom.tripId, null);
  });

  it('editReminder cancels the old notification and schedules a new one when remindAt changes', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    const oldNotifId = r.notificationId!;
    assert.ok(fake.scheduled.has(oldNotifId));

    const updated = await editReminder(r.id, { remindAt: FUTURE_2 }, storage);
    assert.ok(updated);
    assert.notEqual(updated!.notificationId, oldNotifId);
    assert.equal(fake.scheduled.has(oldNotifId), false, 'old notification must be cancelled, not orphaned');
    assert.ok(fake.scheduled.has(updated!.notificationId!));
    assert.equal(fake.scheduled.size, 1, 'exactly one live notification after edit');
  });

  it('editReminder leaves the notification alone when only title/note change', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    const oldNotifId = r.notificationId!;
    const updated = await editReminder(r.id, { title: 'y' }, storage);
    assert.equal(updated!.notificationId, oldNotifId);
    assert.equal(updated!.title, 'y');
  });

  it('snoozeReminder cancels the old notification and reschedules — no duplicate, no orphan', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    const oldNotifId = r.notificationId!;

    const snoozed = await snoozeReminder(r.id, FUTURE_2, storage);
    assert.ok(snoozed);
    assert.equal(snoozed!.status, 'upcoming');
    assert.equal(fake.scheduled.has(oldNotifId), false);
    assert.equal(fake.scheduled.size, 1);
  });

  it('completeReminder cancels the scheduled notification so a completed reminder never fires', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    const completed = await completeReminder(r.id, storage);
    assert.equal(completed!.status, 'completed');
    assert.equal(completed!.notificationId, null);
    assert.equal(fake.scheduled.size, 0);
  });

  it('reopenReminder reschedules a fresh notification for a completed reminder', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    await completeReminder(r.id, storage);
    assert.equal(fake.scheduled.size, 0);

    const reopened = await reopenReminder(r.id, storage);
    assert.equal(reopened!.status, 'upcoming');
    assert.ok(reopened!.notificationId);
    assert.equal(fake.scheduled.size, 1);
  });

  it('deleteReminder cancels the notification and removes the reminder — no orphaned notification id survives', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    await deleteReminder(r.id, storage);
    assert.equal(fake.scheduled.size, 0);
    assert.equal(await getReminder(r.id, storage), null);
    assert.equal((await loadReminders(storage)).length, 0);
  });

  it('a batch of one create + one edit + one snooze + one complete leaves exactly zero live notifications and one persisted reminder', async () => {
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    await editReminder(r.id, { remindAt: FUTURE_2 }, storage);
    await snoozeReminder(r.id, FUTURE, storage);
    await completeReminder(r.id, storage);
    assert.equal(fake.scheduled.size, 0);
    assert.equal((await loadReminders(storage)).length, 1);
  });

  it('loadReminders resolves to an empty array for missing/corrupt storage instead of throwing', async () => {
    const corrupt = makeFakeStorage();
    await corrupt.setItem('@travel_buddy/reminders_v1', 'not json');
    const all = await loadReminders(corrupt);
    assert.deepEqual(all, []);
  });

  it('getReminder / edit / complete / delete on an unknown id resolve to null/no-op instead of throwing', async () => {
    assert.equal(await getReminder('missing', storage), null);
    assert.equal(await editReminder('missing', { title: 'x' }, storage), null);
    assert.equal(await completeReminder('missing', storage), null);
    assert.equal(await reopenReminder('missing', storage), null);
    await deleteReminder('missing', storage); // must not throw
  });

  it('after a change of language the start of the app gives the phone the new word, once, and never leaves it without one', async () => {
    const words = new Map<string, string>();
    let refuse = false;
    _setTestNotifier({ ...fake.notifier, scheduleAt: async (date, content) => {
      const id = refuse ? null : await fake.notifier.scheduleAt(date, content);
      if (id) words.set(id, `${date.toISOString()} ${content.title}`);
      return id;
    } });
    const onPhone = () => [...fake.scheduled.keys()].map((id) => words.get(id));
    const r = await createReminder({ title: 'Pack bags', remindAt: FUTURE, targetType: 'custom' }, storage);
    // As a version without languages has written it: its word is in English.
    const [row] = JSON.parse((await storage.getItem('@travel_buddy/reminders_v1'))!);
    delete row.notificationLanguage;
    await storage.setItem('@travel_buddy/reminders_v1', JSON.stringify([row]));
    assert.equal(await reconcileReminderNotifications('owner', storage), true);
    assert.deepEqual([...fake.scheduled.keys()], [r.notificationId]);

    refuse = true;
    assert.equal(await speaking('vi', () => reconcileReminderNotifications('owner', storage)), true);
    assert.deepEqual(onPhone(), [`${FUTURE} Reminder`]);
    refuse = false;
    for (const [locale, word] of [['vi', 'Lời nhắc'], ['ar', 'تذكير']] as const) {
      assert.equal(await speaking(locale, () => reconcileReminderNotifications('owner', storage)), true);
      assert.deepEqual(onPhone(), [`${FUTURE} ${word}`]);
      const [{ notificationId, ...shown }] = await loadReminders(storage);
      assert.deepEqual([...fake.scheduled], [[notificationId, r.id]]);
      assert.deepEqual({ ...shown, notificationId: r.notificationId }, r); // the screens see no difference
      const before = words.size;
      await speaking(locale, () => reconcileReminderNotifications('owner', storage));
      assert.equal(words.size, before);
    }
  });

  it('a new word that cannot be recorded does not cost the reminder its alert', async () => {
    const r = await createReminder({ title: 'Pack bags', remindAt: FUTURE, targetType: 'custom' }, storage);
    const full: StorageLike = { ...storage, setItem: async () => { throw new Error('disk full'); } };
    assert.equal(await speaking('vi', () => reconcileReminderNotifications('owner', full)), false);
    assert.deepEqual([...fake.scheduled], [[r.notificationId, r.id]]);
  });
});

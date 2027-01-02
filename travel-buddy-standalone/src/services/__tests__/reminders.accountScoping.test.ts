/**
 * Account-scoped storage tests for reminders.ts — read isolation between two
 * accounts, preservation of unowned legacy rows and the flag-OFF layout.
 * The old first-reader attribution and signed-out read expectations exposed
 * other viewers' data. Retain the storage and alert lifecycle checks.
 *
 * See src/config/accountScopedStorageFlag.ts — the flag ships OFF by
 * default; these tests force it on via the test seam to exercise the new
 * code paths without touching the default runtime behavior.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  createReminder, loadReminders, deleteReminder, REMINDERS_STORAGE_KEY,
  _setTestNotifier, reconcileReminderNotifications,
  type StorageLike, type NotifierLike, type Reminder,
} from '../reminders.ts';
import { _setTestAccountScopedStorageFlag } from '../../config/accountScopedStorageFlag.ts';
import { _setTestAccountId } from '../accountId.ts';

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

const FUTURE = new Date(Date.now() + 60 * 60_000).toISOString();

describe('reminders — account-scoped storage (flag on)', () => {
  let storage: StorageLike;
  let fake: ReturnType<typeof makeFakeNotifier>;

  beforeEach(() => {
    storage = makeFakeStorage();
    fake = makeFakeNotifier();
    _setTestNotifier(fake.notifier);
    _setTestAccountScopedStorageFlag(true);
  });

  afterEach(() => {
    _setTestNotifier(null);
    _setTestAccountScopedStorageFlag(null);
    _setTestAccountId(undefined);
  });

  it('read isolation: account A never sees account B\'s reminders', async () => {
    _setTestAccountId('user-a');
    await createReminder({ title: 'A-only', remindAt: FUTURE, targetType: 'custom' }, storage);

    _setTestAccountId('user-b');
    await createReminder({ title: 'B-only', remindAt: FUTURE, targetType: 'custom' }, storage);

    const bList = await loadReminders(storage);
    assert.equal(bList.length, 1);
    assert.equal(bList[0].title, 'B-only');

    _setTestAccountId('user-a');
    const aList = await loadReminders(storage);
    assert.equal(aList.length, 1);
    assert.equal(aList[0].title, 'A-only');
  });

  it('createReminder throws instead of writing when no account is resolvable (never falls back to the legacy key)', async () => {
    _setTestAccountId(null);
    await assert.rejects(
      () => createReminder({ title: 'orphan', remindAt: FUTURE, targetType: 'custom' }, storage),
      /no account is signed in/,
    );
    // Nothing should have leaked into the legacy key either.
    const legacyRaw = await storage.getItem(REMINDERS_STORAGE_KEY);
    assert.equal(legacyRaw, null);
  });

  it('loadReminders resolves to [] (not the legacy list) when no account is resolvable', async () => {
    // Seed the legacy key directly, as if written pre-upgrade.
    const legacy: Reminder[] = [{
      id: 'r1', title: 'legacy', note: null, remindAt: FUTURE, targetType: 'custom',
      targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
      notificationId: null, createdAt: FUTURE, updatedAt: FUTURE,
    }];
    await storage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(legacy));

    _setTestAccountId(null);
    const list = await loadReminders(storage);
    assert.deepEqual(list, []);
  });

  it('retains the original legacy blob without attributing it and cancels its alert', async () => {
    const legacyNotifId = 'legacy-notif-1';
    fake.scheduled.set(legacyNotifId, 'r1'); // simulate a notification scheduled before migration
    const legacy: Reminder[] = [{
      id: 'r1', title: 'legacy reminder', note: null, remindAt: FUTURE, targetType: 'custom',
      targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
      notificationId: legacyNotifId, createdAt: FUTURE, updatedAt: FUTURE,
    }];
    await storage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(legacy));

    _setTestAccountId('user-a');
    assert.deepEqual(await loadReminders(storage), []);
    assert.equal(await reconcileReminderNotifications('user-a', storage), true);
    assert.equal(await storage.getItem(REMINDERS_STORAGE_KEY), JSON.stringify(legacy));
    assert.equal(await storage.getItem('@travel_buddy/reminders_scoped_v1:user-a'), null);
    assert.equal(fake.scheduled.has(legacyNotifId), false, 'the legacy scheduled notification must be cancelled during migration');
  });

  it('retains proven shared rows across a layout change and never copies them twice', async () => {
    const legacy: Reminder[] = [{
      id: 'r1', title: 'legacy', note: null, remindAt: FUTURE, targetType: 'custom',
      targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
      notificationId: null, createdAt: FUTURE, updatedAt: FUTURE,
    }];
    _setTestAccountId('user-a');
    const owned = JSON.stringify([{ ...legacy[0], localOwnerId: 'user-a' }]);
    await storage.setItem(REMINDERS_STORAGE_KEY, owned);
    const first = await loadReminders(storage);
    assert.equal(first.length, 1);

    // Create a second reminder for the same account after migration.
    await createReminder({ title: 'new one', remindAt: FUTURE, targetType: 'custom' }, storage);

    const second = await loadReminders(storage);
    assert.equal(second.length, 2, 'owned reminder + newly created one, no duplication');
    assert.equal(await storage.getItem(REMINDERS_STORAGE_KEY), owned);
  });

  it('a wrongly-attributed migration does not resurrect a live notification for the new owner', async () => {
    // Simulates: device previously used by user-a, now user-b signs in first
    // post-upgrade. Access must never attribute the blob to user-b
    // but must still cancel the OS notification so user-b never receives a
    // notification for a reminder they have no context for.
    const legacyNotifId = 'notif-from-user-a';
    fake.scheduled.set(legacyNotifId, 'r1');
    const legacy: Reminder[] = [{
      id: 'r1', title: 'was actually user-a\'s reminder', note: null, remindAt: FUTURE, targetType: 'custom',
      targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
      notificationId: legacyNotifId, createdAt: FUTURE, updatedAt: FUTURE,
    }];
    await storage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(legacy));

    _setTestAccountId('user-b');
    assert.deepEqual(await loadReminders(storage), []);
    assert.equal(await reconcileReminderNotifications('user-b', storage), true);
    assert.deepEqual(await loadReminders(storage), []);
    assert.equal(fake.scheduled.size, 0, 'no live notification should survive migration regardless of attribution correctness');
  });
});

describe('reminders — flag OFF retains the shared physical layout with owner checks', () => {
  let storage: StorageLike;
  let fake: ReturnType<typeof makeFakeNotifier>;

  beforeEach(() => {
    storage = makeFakeStorage();
    fake = makeFakeNotifier();
    _setTestNotifier(fake.notifier);
    _setTestAccountScopedStorageFlag(false);
    _setTestAccountId('user-a');
  });

  afterEach(() => {
    _setTestNotifier(null);
    _setTestAccountScopedStorageFlag(null);
    _setTestAccountId(undefined);
  });

  it('uses the shared key but refuses unauthenticated reads and writes', async () => {
    _setTestAccountId(null);
    await assert.rejects(createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage));
    _setTestAccountId('user-a');
    const r = await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    assert.ok(r.id);

    const raw = await storage.getItem(REMINDERS_STORAGE_KEY);
    assert.ok(raw, 'shared key still used');
    _setTestAccountId(null);
    assert.deepEqual(await loadReminders(storage), []);
    _setTestAccountId('user-a');

    const all = await loadReminders(storage);
    assert.equal(all.length, 1);
    assert.equal(all[0].id, r.id);

    await deleteReminder(r.id, storage);
    assert.deepEqual(await loadReminders(storage), []);
  });

  it('never creates a scoped key when the flag is off', async () => {
    await createReminder({ title: 'x', remindAt: FUTURE, targetType: 'custom' }, storage);
    // Account checks must not turn on the scoped layout.
    const raw = await storage.getItem('@travel_buddy/reminders_scoped_v1:user-a');
    assert.equal(raw, null);
  });

  it('preserves legacy data in place and cancels unowned notifications on reconciliation', async () => {
    const preExistingNotifId = 'pre-existing-live-notification';
    fake.scheduled.set(preExistingNotifId, 'r1');
    const preUpgrade: Reminder[] = [{
      id: 'r1', title: 'was already there pre-upgrade', note: null, remindAt: FUTURE, targetType: 'custom',
      targetId: null, tripId: null, targetLabel: null, status: 'upcoming',
      notificationId: preExistingNotifId, createdAt: FUTURE, updatedAt: FUTURE,
    }];
    const preRaw = JSON.stringify(preUpgrade);
    await storage.setItem(REMINDERS_STORAGE_KEY, preRaw);

    assert.deepEqual(await loadReminders(storage), []);
    await createReminder({ title: 'newly added', remindAt: FUTURE, targetType: 'custom' }, storage);
    assert.ok(fake.scheduled.has(preExistingNotifId), 'reading or appending must not claim or rewrite a legacy alert');
    assert.equal(await reconcileReminderNotifications('user-a', storage), true);
    assert.equal(fake.scheduled.has(preExistingNotifId), false);
    assert.equal(fake.scheduled.size, 1, 'the new owned alert remains scheduled');
    assert.equal(
      await storage.getItem('@travel_buddy/reminders_scoped_v1:user-a'),
      null,
      'no scoped key may exist — this data is not "unmigrated pending", it was never a migration candidate',
    );
    // The legacy key itself: still present, and the original entry still
    // byte-identical within it (a second reminder was appended alongside).
    const finalRaw = await storage.getItem(REMINDERS_STORAGE_KEY);
    assert.ok(finalRaw, 'legacy key must still exist');
    const finalParsed: Reminder[] = JSON.parse(finalRaw!);
    const original = finalParsed.find((r) => r.id === 'r1');
    assert.deepEqual(original, preUpgrade[0], 'the pre-existing entry must be byte-identical to what was written before this ran');
  });
});

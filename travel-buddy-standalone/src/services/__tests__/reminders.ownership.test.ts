import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as repo from '../reminders.ts';
import { _setTestAccountScopedStorageFlag as layout } from '../../config/accountScopedStorageFlag.ts';
import { _setTestAccountId as login } from '../accountId.ts';

const at = new Date(Date.now() + 86_400_000).toISOString();
const input = { title: 'Private hotel', note: 'Room 37', remindAt: at, targetType: 'custom' as const };
const shared = repo.REMINDERS_STORAGE_KEY;
const scoped = '@travel_buddy/reminders_scoped_v1:alice';
const legacy = { ...input, id: 'rem_legacy', createdAt: at, updatedAt: at, notificationId: 'old', status: 'upcoming' };
function device() {
  const disk = new Map<string, string>();
  const alerts = new Map<string, string>();
  const contents: unknown[] = [];
  const storage: repo.StorageLike = {
    async getItem(key) { return disk.get(key) ?? null; },
    async setItem(key, raw) { disk.set(key, raw); },
    async removeItem(key) { disk.delete(key); },
  };
  const notifier: repo.NotifierLike = {
    async scheduleAt(_date, content) {
      contents.push(content);
      const id = 'notification-' + contents.length;
      alerts.set(id, String(content.data?.reminderId));
      return id;
    },
    async cancel(id) { if (id) alerts.delete(id); },
    async pending() { return new Map(alerts); },
  };
  repo._setTestNotifier(notifier);
  return { disk, storage, alerts, contents, notifier };
}

describe('local reminder ownership and device queue', () => {
  beforeEach(() => { layout(false); login('alice'); });
  afterEach(() => { layout(null); login(undefined); repo._setTestNotifier(null); });

  for (const enabled of [false, true]) {
    it('isolates new reads and all mutations, including by id, layout=' + enabled, async () => {
      layout(enabled);
      const { storage, alerts } = device();
      const a = await repo.createReminder(input, storage);
      login('bob');
      assert.deepEqual(await repo.loadReminders(storage), []);
      assert.equal(await repo.getReminder(a.id, storage), null);
      assert.equal(await repo.editReminder(a.id, { title: 'changed' }, storage), null);
      assert.equal(await repo.completeReminder(a.id, storage), null);
      assert.equal(await repo.snoozeReminder(a.id, at, storage), null);
      assert.equal(await repo.reopenReminder(a.id, storage), null);
      await repo.deleteReminder(a.id, storage);
      assert.ok(alerts.has(a.notificationId!));
      const b = await repo.createReminder({ ...input, title: 'Different' }, storage);
      login(null);
      assert.deepEqual(await repo.loadReminders(storage), []);
      await assert.rejects(repo.createReminder(input, storage));
      login('alice');
      assert.deepEqual(await repo.loadReminders(storage), [a]);
      assert.equal(await repo.getReminder(b.id, storage), null);
    });

    it('never assigns legacy or previously guessed scoped rows to a viewer, layout=' + enabled, async () => {
      layout(enabled);
      const { storage, disk } = device();
      const original = JSON.stringify([legacy]);
      disk.set(shared, original);
      disk.set(scoped, original);
      for (const viewer of ['alice', 'bob', 'alice']) {
        login(viewer);
        assert.deepEqual(await repo.loadReminders(storage), []);
        await repo.deleteReminder(legacy.id, storage);
      }
      assert.equal(disk.get(shared), original);
      assert.equal(disk.get(scoped), original);
    });
  }

  it('never sends title, note, owner or attachment to the operating system', async () => {
    const { storage, contents } = device();
    const r = await repo.createReminder({ ...input, targetType: 'trip', targetLabel: 'Hotel address', targetId: 'trip-private' }, storage);
    assert.deepEqual(contents, [{ title: 'Reminder', data: { reminderId: r.id, actionUrl: '/reminders/' + r.id } }]);
  });

  it('preserves simultaneous creates and serializes a read followed by an edit', async () => {
    const { storage, alerts } = device();
    const both = await Promise.all([repo.createReminder(input, storage), repo.createReminder(input, storage)]);
    const [a, b] = both;
    assert.notEqual(a.id, b.id);
    assert.deepEqual(await repo.loadReminders(storage), both);
    await Promise.all([repo.editReminder(a.id, { title: 'One' }, storage), repo.editReminder(a.id, { note: 'Two' }, storage)]);
    const saved = await repo.getReminder(a.id, storage);
    assert.equal(saved?.title, 'One');
    assert.equal(saved?.note, 'Two');
    assert.equal(alerts.size, 2);
  });

  it('cancels an uncommitted schedule on a failed write, retrying only on explicit create', async () => {
    const { storage, alerts } = device();
    const save = storage.setItem;
    storage.setItem = async () => { throw Error('full'); };
    await assert.rejects(repo.createReminder(input, storage));
    assert.equal(alerts.size, 0);
    storage.setItem = save;
    await repo.createReminder(input, storage);
    assert.equal(alerts.size, 1);
  });

  it('invalidates a queued operation and cleans up an in-flight schedule across A → B → A', async () => {
    const { storage, notifier, alerts } = device();
    const schedule = notifier.scheduleAt;
    let entered!: () => void, resume!: () => void;
    const wait = new Promise<void>(resolve => { entered = resolve; });
    notifier.scheduleAt = async (...args) => {
      entered();
      await new Promise<void>(resolve => { resume = resolve; });
      return schedule(...args);
    };
    const pending = repo.createReminder(input, storage);
    await wait;
    notifier.scheduleAt = schedule;
    const queued = repo.createReminder(input, storage);
    login('bob'); login('alice'); resume();
    const results = await Promise.allSettled([pending, queued]);
    assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected']);
    assert.deepEqual(await repo.loadReminders(storage), []);
    assert.equal(alerts.size, 0);
  });

  it('preserves a corrupt legacy value without assuming an empty database', async () => {
    const { storage, disk, alerts } = device();
    disk.set(shared, '{"bad":"shape"}');
    await assert.rejects(repo.createReminder(input, storage));
    assert.equal(disk.get(shared), '{"bad":"shape"}');
    assert.equal(alerts.size, 0);
  });

  it('reopens the same IDs and updates the original records across a storage rollout and rollback', async () => {
    const { storage } = device();
    const a = await repo.createReminder(input, storage);
    layout(true);
    const b = await repo.createReminder(input, storage);
    await repo.editReminder(a.id, { title: 'Updated' }, storage);
    layout(false);
    assert.equal((await repo.getReminder(a.id, storage))?.title, 'Updated');
    assert.equal((await repo.getReminder(b.id, storage))?.id, b.id);
    await repo.deleteReminder(b.id, storage);
    layout(true);
    assert.deepEqual((await repo.loadReminders(storage)).map(r => r.id), [a.id]);
  });

  it('keeps the only notification identifier until native cancellation is confirmed', async () => {
    const { storage, alerts, notifier } = device();
    const row = await repo.createReminder(input, storage);
    const cancel = notifier.cancel;
    notifier.cancel = async () => {};
    await assert.rejects(repo.deleteReminder(row.id, storage));
    await assert.rejects(repo.completeReminder(row.id, storage));
    assert.deepEqual(await repo.getReminder(row.id, storage), row);
    assert.equal(alerts.size, 1);
    notifier.cancel = cancel;
    await repo.deleteReminder(row.id, storage);
    assert.equal(alerts.size, 0);
  });

  it('reconciles logout and a fresh process without duplicating, prompting or assigning legacy rows', async () => {
    const { storage, alerts, disk, notifier } = device();
    const a = await repo.createReminder(input, storage);
    const original = JSON.stringify([legacy, ...JSON.parse(disk.get(shared)!)]);
    disk.set(shared, original);
    alerts.set('old', legacy.id);
    alerts.set('orphan', 'rem_missed_ack');
    const schedule = notifier.scheduleAt;
    notifier.scheduleAt = async (...args) => {
      assert.equal(args[2], false, 'background repair must not prompt');
      return schedule(...args);
    };
    login(null);
    assert.equal(await repo.reconcileReminderNotifications(null, storage), true);
    assert.equal(alerts.size, 0);
    assert.equal(disk.get(shared), original);
    const restart = { ...storage };
    login('bob');
    assert.equal(await repo.reconcileReminderNotifications('bob', restart), true);
    assert.equal(alerts.size, 0);
    login('alice');
    await Promise.all([repo.reconcileReminderNotifications('alice', restart), repo.reconcileReminderNotifications('alice', restart)]);
    const restored = await repo.getReminder(a.id, restart);
    assert.notEqual(restored?.notificationId, a.notificationId);
    assert.deepEqual([...alerts], [[restored?.notificationId, a.id]]);
    assert.deepEqual(JSON.parse(disk.get(shared)!)[0], legacy);
    login('bob');
    await repo.reconcileReminderNotifications('bob', restart);
    assert.equal(alerts.size, 0);
  });

  it('treats native uncertainty as pending and never cancels a mismatched identifier', async () => {
    const { storage, notifier, alerts } = device();
    const a = await repo.createReminder(input, storage);
    const queued = notifier.pending;
    notifier.pending = async () => null;
    assert.equal(await repo.reconcileReminderNotifications('alice', storage), false);
    await assert.rejects(repo.snoozeReminder(a.id, at, storage));
    assert.deepEqual([...alerts], [[a.notificationId, a.id]]);
    notifier.pending = queued;
    alerts.set(a.notificationId!, 'rem_other');
    await assert.rejects(repo.deleteReminder(a.id, storage));
    assert.equal(alerts.get(a.notificationId!), 'rem_other');
  });

  it('does not lose the original time after a failed edit, and recovers exactly one schedule', async () => {
    const { storage, alerts } = device();
    const a = await repo.createReminder(input, storage);
    const save = storage.setItem;
    storage.setItem = async () => { throw Error('full'); };
    await assert.rejects(repo.snoozeReminder(a.id, new Date(Date.now() + 172_800_000).toISOString(), storage));
    storage.setItem = save;
    await repo.reconcileReminderNotifications('alice', storage);
    const row = await repo.getReminder(a.id, storage);
    assert.equal(row?.remindAt, at);
    assert.deepEqual([...alerts], [[row?.notificationId, a.id]]);
  });

  it('retires only verified scoped records on explicit logout, after confirmed cancellation', async () => {
    layout(true);
    const { storage, disk, alerts, notifier } = device();
    const row = await repo.createReminder(input, storage);
    disk.set(scoped, JSON.stringify([legacy, ...JSON.parse(disk.get(scoped)!)]));
    const cancel = notifier.cancel;
    notifier.cancel = async () => {};
    assert.equal(await repo.clearScopedRemindersForLogout('alice', storage), false);
    assert.equal(alerts.size, 1);
    assert.deepEqual(await repo.getReminder(row.id, storage), row);
    notifier.cancel = cancel;
    assert.equal(await repo.clearScopedRemindersForLogout('alice', storage), true);
    assert.deepEqual(JSON.parse(disk.get(scoped)!), [legacy]);
    assert.equal(alerts.size, 0);
  });

  it('recognizes a committed write after lost acknowledgement without cancelling or duplicating the schedule', async () => {
    const { storage, alerts } = device();
    const save = storage.setItem;
    storage.setItem = async (key, value) => { await save(key, value); throw Error('lost response'); };
    const row = await repo.createReminder(input, storage);
    assert.deepEqual(await repo.loadReminders(storage), [row]);
    assert.deepEqual([...alerts], [[row.notificationId, row.id]]);
    await repo.deleteReminder(row.id, storage);
    assert.deepEqual(await repo.loadReminders(storage), []);
    assert.equal(alerts.size, 0);
  });

  it('drops the delayed result when a viewer changes during disk reads', async () => {
    const { storage } = device();
    await repo.createReminder(input, storage);
    const read = storage.getItem;
    storage.getItem = async key => {
      const result = await read(key);
      login('bob');
      return result;
    };
    assert.deepEqual(await repo.loadReminders(storage), []);
  });

  for (const enabled of [false, true]) {
    it('schedules a reminder saved without permission once permission is given, never prompting, layout=' + enabled, async () => {
      layout(enabled);
      const { storage, alerts, notifier } = device();
      const allowed = notifier.scheduleAt;
      const prompts: unknown[] = [];
      const refused: repo.NotifierLike['scheduleAt'] = async (_date, _content, allowPrompt) => { prompts.push(allowPrompt); return null; };
      notifier.scheduleAt = refused;
      const row = await repo.createReminder(input, storage);
      const done = await repo.createReminder({ ...input, title: 'Done' }, storage);
      await repo.completeReminder(done.id, storage);
      const past = await repo.createReminder({ ...input, title: 'Past', remindAt: new Date(Date.now() - 1000).toISOString() }, storage);
      assert.equal(row.notificationId, null);
      prompts.length = 0;
      // Still denied: nothing is scheduled or lost, and nobody is asked.
      assert.equal(await repo.reconcileReminderNotifications('alice', storage), false);
      assert.deepEqual([...prompts], [false]);
      assert.equal(alerts.size, 0);
      assert.deepEqual(await repo.getReminder(row.id, storage), row);

      notifier.scheduleAt = async (...args) => { prompts.push(args[2]); return allowed(...args); };
      login('bob');
      await repo.reconcileReminderNotifications('bob', storage);
      assert.equal(alerts.size, 0, 'another account schedules nothing');
      login('alice');
      await Promise.all([repo.reconcileReminderNotifications('alice', storage), repo.reconcileReminderNotifications('alice', storage)]);
      assert.equal(await repo.reconcileReminderNotifications('alice', storage), true);
      const saved = await repo.getReminder(row.id, storage);
      assert.ok(saved?.notificationId);
      assert.deepEqual([...alerts], [[saved.notificationId, row.id]]);
      assert.deepEqual(prompts, [false, false]);
      assert.equal((await repo.getReminder(done.id, storage))?.notificationId, null);
      assert.equal((await repo.getReminder(past.id, storage))?.notificationId, null);
    });
  }

  it('keeps one alert when the saved identifier was lost after scheduling', async () => {
    const { storage, alerts, disk } = device();
    const row = await repo.createReminder(input, storage);
    // The process ended between the native schedule and the disk write.
    disk.set(shared, JSON.stringify(JSON.parse(disk.get(shared)!).map((r: object) => ({ ...r, notificationId: null }))));
    assert.equal(alerts.size, 1);
    assert.equal(await repo.reconcileReminderNotifications('alice', storage), true);
    const saved = await repo.getReminder(row.id, storage);
    assert.deepEqual([...alerts], [[saved?.notificationId, row.id]]);
  });
});

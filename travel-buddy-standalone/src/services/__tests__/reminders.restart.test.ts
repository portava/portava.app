/** A fresh process per phase. Only the fixture's disk and simulated OS queue survive. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _setTestAccountId } from '../accountId.ts';
import { _setTestAccountScopedStorageFlag } from '../../config/accountScopedStorageFlag.ts';
import {
  _setTestNotifier, createReminder, loadReminders, reconcileReminderNotifications, snoozeReminder,
  type StorageLike,
} from '../reminders.ts';

const [phase, root, layout] = process.argv.slice(2);
// The suite loads this file through tsx as CommonJS. Child phases also run directly under Node.
async function runFixture(phase: string, root: string, layout: string) {
  const alerts = join(root, 'schedules.json');
  const rowFile = (key: string) => join(root, encodeURIComponent(key));
  const queue = (): [string, string][] => existsSync(alerts) ? JSON.parse(readFileSync(alerts, 'utf8')) : [];
  const storage: StorageLike = {
    async getItem(key) { return existsSync(rowFile(key)) ? readFileSync(rowFile(key), 'utf8') : null; },
    async setItem(key, raw) {
      // The old alert has been cancelled and its replacement is already on the OS queue.
      if (phase === 'fixture-interrupt') process.exit(73);
      writeFileSync(rowFile(key), raw);
    },
    async removeItem(key) { rmSync(rowFile(key), { force: true }); },
  };
  _setTestNotifier({
    async pending() { return new Map(queue()); },
    async cancel(id) { writeFileSync(alerts, JSON.stringify(queue().filter(([key]) => key !== id))); },
    async scheduleAt(_date, content, allowPrompt) {
      if (phase !== 'fixture-start' && phase !== 'fixture-interrupt') assert.equal(allowPrompt, false);
      const identifier = phase + '-' + queue().length;
      writeFileSync(alerts, JSON.stringify([...queue(), [identifier, content.data?.reminderId]]));
      return identifier;
    },
  });
  const viewer = phase === 'fixture-switch' ? 'second' : 'first';
  _setTestAccountScopedStorageFlag(layout === 'scoped');
  _setTestAccountId(viewer);
  if (phase === 'fixture-start') {
    const saved = await createReminder({
      title: 'Private fixture', targetType: 'custom', remindAt: new Date(Date.now() + 3_600_000).toISOString(),
    }, storage);
    writeFileSync(join(root, 'expected.json'), JSON.stringify(saved));
  } else {
    const expected = JSON.parse(readFileSync(join(root, 'expected.json'), 'utf8'));
    if (phase === 'fixture-interrupt') {
      await snoozeReminder(expected.id, new Date(Date.now() + 7_200_000).toISOString(), storage);
      assert.fail('process did not interrupt at persistence');
    }
    assert.equal(await reconcileReminderNotifications(viewer, storage), true);
    const entries = await loadReminders(storage);
    if (phase === 'fixture-switch') {
      assert.deepEqual(entries, []);
      assert.deepEqual(queue(), []);
    } else {
      assert.equal(entries.length, 1);
      assert.equal(entries[0].id, expected.id);
      assert.equal(entries[0].remindAt, expected.remindAt);
      assert.deepEqual(queue(), [[entries[0].notificationId, expected.id]]);
      assert.match(entries[0].notificationId!, phase === 'fixture-again' ? /^fixture-return-/ : new RegExp('^' + phase + '-'));
    }
  }
}

if (phase?.startsWith('fixture-')) {
  void runFixture(phase, root, layout).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  for (const mode of ['shared', 'scoped']) {
    test('interrupted snooze, recovery, account change and second restart in ' + mode + ' layout', () => {
      const directory = mkdtempSync(join(tmpdir(), 'rumazi-local-reminders-'));
      try {
        for (const step of ['start', 'interrupt', 'recover', 'switch', 'return', 'again']) {
          const child = spawnSync(process.execPath, [
            '--experimental-strip-types', fileURLToPath(import.meta.url), 'fixture-' + step, directory, mode,
          ], { encoding: 'utf8', timeout: 15000, env: { NODE_ENV: 'test' } });
          assert.equal(child.status, step === 'interrupt' ? 73 : 0, step + ' ' + child.stderr);
        }
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    });
  }
}

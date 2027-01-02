import assert from 'node:assert/strict';
import { it } from 'node:test';
import { iosUploadTask } from '../iosUploadTask.ts';
import { createUploadLifetime } from '../uploadLifetime.ts';
import type { FsUploadResult } from '../backgroundTransfer.ts';

it('first attempts use just the background session', async () => {
  const task = iosUploadTask(now => {
    assert.equal(now, false);
    return { uploadAsync: async () => ({ status: 200 }) };
  }, false);
  assert.equal((await task.uploadAsync())?.status, 200);
});

for (const status of [200, 400, 403, 429, 503]) {
  it(`keeps the renewed PUT HTTP ${status} response without repeating the write`, async () => {
    const response = { status, headers: { 'Retry-After': '8' } };
    const task = iosUploadTask(now => {
      assert.equal(now, true);
      return { uploadAsync: async () => response };
    }, true);
    assert.equal(await task.uploadAsync(), response);
  });
}

it('waits for cancellation to settle before handing off a slow part', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const slow = Promise.withResolvers<FsUploadResult | null>();
  const task = iosUploadTask(now => ({
    uploadAsync: async () => {
      calls.push(now ? 'immediate' : 'background');
      return now ? slow.promise : { status: 200 };
    },
    cancelAsync: async () => { calls.push('cancel'); },
  }), true);
  const pending = task.uploadAsync();
  t.mock.timers.tick(10_000);
  assert.deepEqual(calls, ['immediate', 'cancel']);
  slow.resolve(null);
  assert.equal((await pending)?.status, 200);
  assert.deepEqual(calls, ['immediate', 'cancel', 'background']);
});

it('does not issue another PUT if the response wins the cancellation race', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = Promise.withResolvers<FsUploadResult>();
  const task = iosUploadTask(now => {
    assert.ok(now);
    return { uploadAsync: () => late.promise, cancelAsync: async () => {} };
  }, true);
  const pending = task.uploadAsync();
  t.mock.timers.tick(10_000);
  late.resolve({ status: 200 });
  assert.equal((await pending)?.status, 200);
});

it('uses background once for a network error on the renewed URL', async () => {
  const calls: boolean[] = [];
  const task = iosUploadTask(now => ({
    uploadAsync: async () => {
      calls.push(now);
      if (now) throw new Error('offline');
      return { status: 200 };
    },
  }), true);
  await task.uploadAsync();
  assert.deepEqual(calls, [true, false]);
});

it('never restarts on explicit cancellation or a lost owner', async () => {
  for (const ownerChanged of [false, true]) {
    let current = true;
    const owner = { isCurrent: () => current } as Parameters<typeof createUploadLifetime>[0];
    const lifetime = createUploadLifetime(owner);
    const slow = Promise.withResolvers<null>();
    const task = iosUploadTask(now => {
      assert.ok(now);
      return { uploadAsync: () => slow.promise, cancelAsync: async () => slow.resolve(null) };
    }, true, lifetime);
    const pending = task.uploadAsync();
    if (ownerChanged) { current = false; slow.resolve(null); }
    else lifetime.cancel();
    await assert.rejects(pending, /session changed/);
    lifetime.dispose();
  }
});

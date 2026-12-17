import { it } from 'node:test';
import assert from 'node:assert/strict';
import { androidUploadTasks, type AndroidUploadModule } from '../androidBackgroundUpload.ts';
import { createUploadLifetime } from '../uploadLifetime.ts';
import { newPostcardUploadJob, runPostcardUpload, type PipelineDeps, type PostcardUploadInput } from '../postcardUploadPipeline.ts';
import { PostcardUploadQueue, queueKey } from '../postcardUploadQueue.ts';

const input: PostcardUploadInput = { asset: { uri: 'file:///private/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg', isVideo: false, fileSizeBytes: 5, width: 1, height: 1, durationSeconds: null }, visibility: 'private', location: {}, addToPassport: false };
const opts = { httpMethod: 'PUT' as const, uploadType: 0, sessionType: 0, headers: { 'Content-Type': 'image/jpeg' } };
function ownerFixture() {
  let current = true;
  let observer = () => {};
  const owner = { ownerId: 'a', sessionId: 'session-a', isCurrent: () => current, invalidate: () => { current = false; } };
  const lifetime = createUploadLifetime(owner, (check) => { observer = check; return () => {}; });
  return { lifetime, change: () => { current = false; observer(); } };
}
function nativeFixture() {
  let clearCount = 0;
  let uploadCount = 0;
  const listeners = new Map<string, ((p: { owner: string }) => void) | ((p: { id: string; totalBytesSent: number; totalBytesExpectedToSend: number }) => void)>();
  const native: AndroidUploadModule = {
    wasCancelledAsync: async () => false, cancelOwnerAsync: async () => { clearCount++; },
    bindAsync: async () => {}, clearAsync: async () => { clearCount++; }, cancelAsync: async () => {},
    uploadAsync: async () => { uploadCount++; return { status: 200 }; },
    addListener: (event, listener) => { listeners.set(event, listener); return { remove: () => { listeners.delete(event); } }; },
  };
  return { native, listeners, clears: () => clearCount, uploads: () => uploadCount };
}
it('session change clears native transfers and prevents a staged task starting', async () => {
  const { lifetime, change } = ownerFixture(); const n = nativeFixture();
  try {
    const make = await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    const task = make('https://storage.example/signed', 'file:///private/part', opts);
    change();
    await assert.rejects(task.uploadAsync(), /session changed/);
    assert.equal(n.uploads(), 0); assert.equal(n.clears(), 1);
  } finally { lifetime.dispose(); }
});
it('owner change while binding cannot activate a late native upload', async () => {
  const { lifetime, change } = ownerFixture(); const n = nativeFixture(); let release!: () => void;
  n.native.bindAsync = () => new Promise<void>((r) => { release = r; });
  try {
    const binding = androidUploadTasks(n.native, lifetime, 'https://storage.example');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    change(); release();
    await assert.rejects(binding, /session changed/); assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});
it('a notification receipt arriving while binding prevents network work and clears the job once', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  let receipt: string | undefined;
  n.native.wasCancelledAsync = async key => key === receipt;
  n.native.bindAsync = async key => { receipt = key; };
  try {
    await assert.rejects(androidUploadTasks(n.native, lifetime, 'https://storage.example'), /cancelled/);
    assert.equal(lifetime.signal.reason, 'user');
    assert.equal(n.listeners.size, 0);
    assert.equal(n.clears(), 1);
    assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});
it('a cancel for a previous job never aborts the new job on the same account', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  try {
    const make = await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    const notify = n.listeners.get('onUploadCancelled') as (event: { owner: string }) => void;
    notify({ owner: 'earlier' });
    assert.equal(lifetime.signal.aborted, false);
    assert.equal((await make('https://storage.example/signed', 'file:///private/part', opts).uploadAsync())?.status, 200);
    assert.equal(n.clears(), 0);
  } finally { lifetime.dispose(); }
});
it('notification cancellation aborts this job and removes its native listener', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  try {
    await androidUploadTasks(n.native, lifetime, 'https://storage.example');
    (n.listeners.get('onUploadCancelled') as (p: { owner: string }) => void)({ owner: 'different-job' });
    assert.equal(lifetime.signal.aborted, false);
    (n.listeners.get('onUploadCancelled') as (p: { owner: string }) => void)({ owner: lifetime.key });
    assert.equal(lifetime.signal.aborted, true); assert.equal(n.listeners.size, 0);
  } finally { lifetime.dispose(); }
});
function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    createShell: async () => ({ ok: true, data: { id: 'post' } }), reserveSlot: async () => ({ ok: true, data: { mediaId: 'media', uploadUrl: 'signed' } }),
    readFile: async () => ({ size: 5, slice: () => new Uint8Array(5) }), resumable: { enabled: false, transport: { api: async () => ({ status: 404, body: null, retryAfter: null }), putPart: async () => ({ status: 200, retryAfter: null }) } },
    putWhole: async () => ({ ok: true }), extractPoster: async () => null, uploadPoster: async () => null,
    complete: async () => ({ ok: true, data: {} }), discardShell: async () => {}, persist: async () => {}, now: () => 1,
    env: { sleep: async () => {}, random: () => 0 }, ...overrides,
  };
}
it('account replacement during bytes pauses the original job without publishing or deleting', async () => {
  let current = true; let completed = 0; let deleted = 0;
  const job = await runPostcardUpload(newPostcardUploadJob('job', 'a', input, 1), deps({
    isCurrent: () => current,
    putWhole: async () => { current = false; return { ok: false }; },
    complete: async () => { completed++; return { ok: true, data: {} }; }, discardShell: async () => { deleted++; },
  }));
  assert.equal(job.stage, 'slot'); assert.equal(job.retryable, true); assert.equal(completed, 0); assert.equal(deleted, 0);
});
it('queue cancel interrupts the in-flight transport and cleans the original shell once', async () => {
  const storage = new Map<string, string>(); let entered!: () => void; let disposed = 0; let deleted = 0;
  const started = new Promise<void>((r) => { entered = r; });
  let resolvePut!: (value: { ok: boolean }) => void;
  const runtime = deps({ cancel: () => { resolvePut({ ok: false }); }, dispose: () => { disposed++; },
    putWhole: () => { entered(); return new Promise((r) => { resolvePut = r; }); }, discardShell: async () => { deleted++; } });
  const queue = new PostcardUploadQueue({ storage: { getItem: async (k) => storage.get(k) ?? null, setItem: async (k, v) => { storage.set(k,v); } }, accountId: async () => 'a', now: () => 1, newId: () => 'job', deps: async () => runtime });
  await queue.enqueue(input); await started; queue.cancel('job'); await queue.resumePending();
  assert.equal(JSON.parse(storage.get(queueKey('a'))!)[0].stage, 'cancelled'); assert.equal(deleted, 1); assert.equal(disposed, 1);
});
it('cancelling during shell creation ends the job instead of silently dropping the cancel request', async () => {
  let cancelled = false;
  const job = await runPostcardUpload(newPostcardUploadJob('job', 'a', input, 1), deps({
    isCancelled: () => cancelled,
    createShell: async () => { cancelled = true; return { ok: false, retryable: true, message: 'aborted' }; },
  }));
  assert.equal(job.stage, 'cancelled');
});

it('an upload enqueued during another transfer drains without waiting for a foreground event', async () => {
  const storage = new Map<string, string>(); let entered!: () => void; let release!: () => void; let id = 0; let puts = 0;
  const started = new Promise<void>((r) => { entered = r; });
  const runtime = deps({ putWhole: async () => { puts++; if (puts === 1) { entered(); await new Promise<void>((r) => { release = r; }); } return { ok: true }; } });
  const queue = new PostcardUploadQueue({ storage: { getItem: async (k) => storage.get(k) ?? null, setItem: async (k, v) => { storage.set(k,v); } }, accountId: async () => 'a', now: () => 1, newId: () => `job-${++id}`, deps: async () => runtime });
  await queue.enqueue(input); await started; await queue.enqueue(input); release(); await queue.resumePending();
  assert.equal(puts, 2);
  assert.equal(JSON.parse(storage.get(queueKey('a'))!).filter((j: { stage: string }) => j.stage === 'done').length, 2);
});

it('a persisted notification cancellation blocks replay after a fresh JS lifetime', async () => {
  const { lifetime } = ownerFixture(); const n = nativeFixture();
  n.native.wasCancelledAsync = async () => true;
  try {
    await assert.rejects(androidUploadTasks(n.native, lifetime, 'https://storage.example'), /cancelled/);
    assert.equal(lifetime.signal.reason, 'user'); assert.equal(n.uploads(), 0);
  } finally { lifetime.dispose(); }
});

it('refuses to overwrite an unreadable queue with a new upload', async () => {
  const first = newPostcardUploadJob('prior', 'a', input, 1);
  for (const raw of ['{', '', '{}', '[null]', JSON.stringify([{ ...first, accountId: 'b' }]),
    JSON.stringify([first, first]), JSON.stringify([{ ...first, stage: 'future' }]),
    JSON.stringify([{ ...first, input: { ...input, visibility: undefined } }])]) {
    let writes = 0;
    const queue = new PostcardUploadQueue({
      storage: { getItem: async () => raw, setItem: async () => { writes++; } },
      accountId: async () => 'a', now: () => 2, newId: () => 'next', deps: async () => deps(),
    });
    await assert.rejects(queue.enqueue(input));
    assert.equal(writes, 0);
  }
});

it('a transient read failure keeps the original job intact for a restart', async () => {
  const first = newPostcardUploadJob('prior', 'a', input, 1);
  let raw = JSON.stringify([first]);
  let offline = true;
  let count = 0;
  const runtime = {
    storage: { getItem: async () => { if (offline) throw new Error('read unavailable'); return raw; },
      setItem: async (_key: string, value: string) => { raw = value; } },
    accountId: async () => 'a', now: () => 2, newId: () => 'next',
    deps: async () => deps({ putWhole: async () => { count++; return { ok: true }; } }),
  };
  await assert.rejects(new PostcardUploadQueue(runtime).enqueue(input));
  assert.equal(raw, JSON.stringify([first]));
  offline = false;
  const relaunched = new PostcardUploadQueue(runtime);
  await relaunched.resumePending();
  await relaunched.resumePending();
  assert.equal(count, 1);
  const jobs = await relaunched.list();
  assert.deepEqual(jobs.map(job => [job.id, job.stage]), [['prior', 'done']]);
});

it('never returns a private list read across accounts or emits a late enqueue to the next account', async () => {
  const raw = JSON.stringify([newPostcardUploadJob('prior', 'a', input, 1)]);
  let account = 'a';
  let switchOnRead = true;
  const events: string[] = [];
  const queue = new PostcardUploadQueue({
    storage: { getItem: async () => { if (switchOnRead) account = 'b'; return raw; },
      setItem: async () => { account = 'b'; } },
    accountId: async () => account, now: () => 2, newId: () => 'next', deps: async () => deps(),
  });
  queue.subscribe(event => events.push(event.job.id));
  assert.deepEqual(await queue.list(), []);
  account = 'a';
  switchOnRead = false;
  assert.equal(await queue.enqueue(input), null);
  assert.deepEqual(events, []);
});

it('rejects an enqueue that loses its sign-in while waiting for the stored list', async () => {
  let valid = true;
  let writes = 0;
  const queue = new PostcardUploadQueue({
    storage: { getItem: async () => { valid = false; return null; }, setItem: async () => { writes++; } },
    captureAccount: () => ({ ownerId: 'a', isCurrent: () => valid }),
    accountId: async () => 'a', now: () => 2, newId: () => 'next', deps: async () => deps(),
  });
  await assert.rejects(queue.enqueue(input), /session changed/);
  assert.equal(writes, 0);
});

it('reports a post-save interruption and resumes from the original durable entry on return', async () => {
  let reads = 0;
  let raw: string | null = null;
  let completed = 0;
  const runtime = {
    storage: { getItem: async () => { if (++reads === 2) throw new Error('unavailable'); return raw; },
      setItem: async (_key: string, value: string) => { raw = value; } },
    accountId: async () => 'a', captureAccount: () => ({ ownerId: 'a', isCurrent: () => true }),
    now: () => 2, newId: () => 'next',
    deps: async () => deps({ complete: async () => { completed++; return { ok: true, data: {} }; } }),
  };
  const queue = new PostcardUploadQueue(runtime);
  const paused = new Promise<string>(resolve => queue.subscribe(e => { if (e.paused) resolve(e.job.id); }));
  const saved = await queue.enqueue(input);
  assert.equal(await paused, saved!.id);
  assert.equal(completed, 0);
  await queue.resumePending();
  assert.equal(completed, 1);
  assert.deepEqual((await queue.list()).map(job => [job.id, job.stage]), [['next', 'done']]);
});

/**
 * Media §37 — the single signed PUT (the shipped default) when its reply is
 * lost or its URL has expired. The fake Storage behaves as the real one does
 * for a URL signed without upsert: one object per URL, a second PUT is refused
 * with 400 although the file is there, and an expired URL is refused with 403.
 * The slot check is the server's own (`upload-session`): `assembled` only when
 * the slot's object is the whole file.
 *
 * Pure node:test — no react-native, no network.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import {
  newPostcardUploadJob,
  runPostcardUpload,
  type PipelineDeps,
  type PostcardUploadInput,
  type PostcardUploadJob,
} from '../postcardUploadPipeline.ts';
import type { FileLike } from '../resumableUpload.ts';

const SIZE = 5;
const input: PostcardUploadInput = {
  asset: { uri: 'file:///photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg', isVideo: false, fileSizeBytes: SIZE, width: 1, height: 1, durationSeconds: null },
  visibility: 'public', location: {}, addToPassport: false,
};
const file: FileLike = { size: SIZE, slice: () => null };

type Reply = 'lost-stored' | 'lost' | number;
type Check = 'lost' | { status: number; body?: unknown };

function world(over: Partial<PipelineDeps> = {}) {
  const log: string[] = [];
  const stored = new Set<string>();
  const expired = new Set<string>();
  /** Forced replies for the next PUTs; without one, Storage answers by its own rules. */
  const puts: Reply[] = [];
  /** Forced replies for the next slot checks. */
  const checks: Check[] = [];
  let slots = 0;
  const deps: PipelineDeps = {
    createShell: async () => { log.push('shell'); return { ok: true, data: { id: 'post-1' } }; },
    reserveSlot: async () => { slots++; log.push(`reserve:m${slots}`); return { ok: true, data: { mediaId: `m${slots}`, uploadUrl: `https://storage.test/m${slots}` } }; },
    readFile: async () => file,
    resumable: {
      enabled: false,
      transport: {
        async api(method, path) {
          assert.equal(method, 'POST');
          const media = /\/api\/postcards\/post-1\/media\/(m\d+)\/upload-session$/.exec(path)?.[1];
          assert.ok(media, `only the slot check is called: ${path}`);
          log.push(`check:${media}`);
          const forced = checks.shift();
          if (forced === 'lost') throw new Error('network');
          if (forced) return { status: forced.status, body: forced.body ?? {}, retryAfter: null };
          const whole = stored.has(media);
          return { status: 200, retryAfter: null, body: {
            chunkBytes: 64, totalBytes: SIZE, receivedBytes: whole ? SIZE : 0, complete: whole, ...(whole ? { assembled: true } : {}),
            missingParts: whole ? [] : [{ index: 0, size: SIZE, uploadUrl: 'https://storage.test/part/0' }],
          } };
        },
        putPart: async () => { throw new Error('no part may travel while the resumable transport is off'); },
      },
    },
    putWhole: async (url) => {
      const media = url.split('/').pop()!;
      const forced = puts.shift();
      let status: number | null;
      if (forced === 'lost-stored') { stored.add(media); status = null; }
      else if (forced === 'lost') status = null;
      else if (typeof forced === 'number') status = forced;
      else if (expired.has(media)) status = 403;
      else if (stored.has(media)) status = 400;
      else { stored.add(media); status = 200; }
      log.push(`put:${media}:${status}`);
      return { ok: status === 200, status, message: `Upload failed (HTTP ${status})` };
    },
    extractPoster: async () => null,
    uploadPoster: async () => null,
    complete: async (_post, media) => {
      log.push(`complete:${media}`);
      return stored.has(media) ? { ok: true, data: {} } : { ok: false, retryable: true, message: 'not stored' };
    },
    publish: async () => { log.push('publish'); return { ok: true, data: {} }; },
    discardShell: async () => { log.push('discard'); },
    persist: async () => {},
    now: () => 1_000,
    env: { sleep: async () => {}, random: () => 0, retry: { maxAttempts: 3, baseMs: 1, maxMs: 1 } },
    ...over,
  };
  return { deps, log, stored, expired, puts, checks };
}

const fresh = () => newPostcardUploadJob('job', 'acct', input, 1_000);
const paused = (): PostcardUploadJob => ({
  ...fresh(), stage: 'slot', postId: 'post-1', mediaId: 'm0', uploadUrl: 'https://storage.test/m0', fileSizeBytes: SIZE, runs: 1, retryable: true,
});

it('a stored file whose reply was lost is completed, not sent again or discarded', async () => {
  const w = world();
  w.puts.push('lost-stored');
  const job = await runPostcardUpload(fresh(), w.deps);
  assert.deepEqual([job.stage, job.lastError], ['done', null]);
  assert.deepEqual(w.log, ['shell', 'reserve:m1', 'put:m1:null', 'put:m1:400', 'check:m1', 'complete:m1', 'publish']);
});

it('a resumed job whose URL expired before the file was stored gets one new URL', async () => {
  const w = world();
  w.expired.add('m0');
  const job = await runPostcardUpload(paused(), w.deps);
  assert.deepEqual([job.stage, job.mediaId, job.lastError], ['done', 'm1', null]);
  assert.deepEqual(w.log, ['put:m0:403', 'check:m0', 'reserve:m1', 'put:m1:200', 'complete:m1', 'publish']);
});

it('a resumed job whose file is already stored is completed on its original slot', async () => {
  for (const status of [400, 401, 403, 409]) {
    const w = world();
    w.stored.add('m0');
    w.puts.push(status);
    const job = await runPostcardUpload(paused(), w.deps);
    assert.equal(job.stage, 'done', String(status));
    assert.deepEqual(w.log, [`put:m0:${status}`, 'check:m0', 'complete:m0', 'publish']);
  }
});

it('a stored file does not need its local copy any more', async () => {
  const w = world({ readFile: async () => { throw new Error('ENOENT'); } });
  w.stored.add('m0');
  const job = await runPostcardUpload(paused(), w.deps);
  assert.equal(job.stage, 'done');
  assert.deepEqual(w.log, ['check:m0', 'complete:m0', 'publish']);
});

it('a local copy that is gone before anything was stored still ends the job', async () => {
  const w = world({ readFile: async () => { throw new Error('ENOENT'); } });
  const job = await runPostcardUpload(paused(), w.deps);
  assert.deepEqual([job.stage, job.lastError], ['failed', 'The original file is no longer on this device.']);
  assert.deepEqual(w.log, ['check:m0', 'discard']);
});

it('the new URL can lose its reply too', async () => {
  const w = world();
  w.puts.push(403, 'lost-stored');
  const job = await runPostcardUpload(paused(), w.deps);
  assert.equal(job.stage, 'done');
  assert.deepEqual(w.log, ['put:m0:403', 'check:m0', 'reserve:m1', 'put:m1:null', 'put:m1:400', 'check:m1', 'complete:m1', 'publish']);
});

it('one new URL per run: a second refusal ends the job', async () => {
  const cases: Array<[Reply[], string[]]> = [
    [[403, 403], ['put:m1:403']],
    [[403, 'lost', 403], ['put:m1:null', 'put:m1:403', 'check:m1']],
  ];
  for (const [replies, tail] of cases) {
    const w = world();
    w.puts.push(...replies);
    const job = await runPostcardUpload(paused(), w.deps);
    assert.deepEqual([job.stage, job.lastError], ['failed', 'Upload failed (HTTP 403)']);
    assert.deepEqual(w.log, ['put:m0:403', 'check:m0', 'reserve:m1', ...tail, 'discard']);
  }
});

it('a refusal of a fresh URL, or of the file itself, is final as before', async () => {
  const first = world();
  first.puts.push(400);
  assert.equal((await runPostcardUpload(fresh(), first.deps)).stage, 'failed');
  assert.deepEqual(first.log, ['shell', 'reserve:m1', 'put:m1:400', 'discard']);
  const tooLarge = world();
  tooLarge.puts.push('lost', 413);
  assert.equal((await runPostcardUpload(fresh(), tooLarge.deps)).stage, 'failed');
  assert.deepEqual(tooLarge.log, ['shell', 'reserve:m1', 'put:m1:null', 'put:m1:413', 'discard']);
});

it('while the server cannot say whether the file is stored, the job pauses and keeps its draft', async () => {
  const answers: Check[] = ['lost', { status: 503 }, { status: 401 }, { status: 404, body: { error: 'feature_disabled' } }];
  for (const answer of answers) {
    const w = world();
    w.stored.add('m0');
    w.checks.push(answer, answer, answer);
    const job = await runPostcardUpload(paused(), w.deps);
    assert.deepEqual([job.stage, job.retryable, job.mediaId], ['slot', true, 'm0'], JSON.stringify(answer));
    assert.ok(!w.log.includes('discard') && !w.log.includes('reserve:m1'));
    w.checks.length = 0;
    assert.equal((await runPostcardUpload(job, w.deps)).stage, 'done', 'the next run finishes it');
    assert.equal(w.log.filter((entry) => entry === 'publish').length, 1);
  }
});

it('a slot the server has already cleared away is replaced', async () => {
  const answers: Check[] = [{ status: 404, body: { error: 'not_found' } }, { status: 409, body: { error: 'conflict' } }];
  for (const answer of answers) {
    const w = world();
    w.expired.add('m0');
    w.checks.push(answer);
    const job = await runPostcardUpload(paused(), w.deps);
    assert.deepEqual([job.stage, job.mediaId], ['done', 'm1']);
  }
});

it('a new URL that cannot be had now pauses the job; a refused one ends it', async () => {
  for (const [retryable, stage] of [[true, 'slot'], [false, 'failed']] as const) {
    const w = world({ reserveSlot: async () => ({ ok: false, retryable, message: 'no slot' }) });
    w.expired.add('m0');
    const job = await runPostcardUpload(paused(), w.deps);
    assert.deepEqual([job.stage, job.lastError], [stage, 'no slot']);
    assert.equal(w.log.includes('discard'), !retryable);
  }
});

it('a cancel or a changed sign-in during the check is honoured', async () => {
  for (const reason of ['cancel', 'session'] as const) {
    let ended = false;
    const w = world({ isCurrent: () => !(ended && reason === 'session'), isCancelled: () => ended && reason === 'cancel' });
    w.stored.add('m0');
    const api = w.deps.resumable.transport.api;
    w.deps.resumable.transport.api = async (...args) => { const answer = await api(...args); ended = true; return answer; };
    const job = await runPostcardUpload(paused(), w.deps);
    assert.equal(job.stage, reason === 'cancel' ? 'cancelled' : 'slot');
    assert.deepEqual(w.log, ['put:m0:400', 'check:m0', ...(reason === 'cancel' ? ['discard'] : [])]);
  }
});

it('reuses the durable asset key after losing a reservation and when renewing a URL', async () => {
  const keys: string[] = [];
  const w = world({
    reserveSlot: async (_post, params) => {
      keys.push(params.operationId);
      if (keys.length === 1) return { ok: false, retryable: true, message: 'lost response' };
      return { ok: true, data: { mediaId: 'm1', uploadUrl: 'https://storage.test/m1' } };
    },
  });
  const first = await runPostcardUpload(fresh(), w.deps);
  assert.equal(first.stage, 'shell');
  w.puts.push('lost', 403);
  const resumed = await runPostcardUpload(JSON.parse(JSON.stringify(first)), w.deps);
  assert.deepEqual(keys, ['job', 'job', 'job']);
  assert.equal(resumed.stage, 'done');
  assert.deepEqual([...w.stored], ['m1']);
  assert.equal(w.log.filter(x => x === 'publish').length, 1);
});

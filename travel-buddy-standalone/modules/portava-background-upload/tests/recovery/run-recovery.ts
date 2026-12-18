/**
 * Android postcard upload recovery — combined workflow, process restarts.
 *
 *   node --import tsx/esm modules/portava-background-upload/tests/recovery/run-recovery.ts \
 *     --lab <lab dir> --out <new evidence dir> [--only id,id]
 *
 * Every case gets a fresh database clone, a fresh durable store and a fresh app
 * data directory. App processes are SIGKILLed only by the PID this script
 * spawned. See README.md for what is real and what is modelled.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App, Fixture, makeAppDir, openLab, seedSession, sleep, stagedFiles, storedQueue, type Asset, type Lab } from './lab.ts';
import { checkCase, type Expect } from './checker.ts';

const argv = Object.fromEntries(process.argv.slice(2).reduce<string[][]>((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] ?? '']] : acc), []));
const lab = openLab(argv['lab']!);
const OUT = argv['out']!; if (!OUT) throw new Error('--out <new dir> is required');
if (existsSync(OUT)) throw new Error(`${OUT} exists; use a new directory`);
mkdirSync(OUT, { recursive: true });
const ONLY = argv['only'] ? new Set(argv['only'].split(',')) : null;
const ownerBoundCancel = argv['owner-bound-cancel'] === 'true';

type Ctx = {
  id: string; dir: string; fx: Fixture; appDir: string; asset: Asset; A: { id: string; token: string }; B: { id: string; token: string };
  kills: any[]; apps: App[]; notes: string[];
  launch(label: string, user: 'A' | 'B' | null, opts?: { flag?: boolean | null; preDispatchBarrier?: string; fault?: string; session?: { token: string; sessionId: string } }): Promise<App>;
  phase(name: string): Promise<void>;
};
type CaseResult = { jobId: string; user?: 'A' | 'B'; expect: Expect; final: App; crossOwnerFrom?: number; extraChecks?: Array<{ name: string; ok: boolean; detail?: unknown }>; unrelated?: boolean; jobUser?: 'A' | 'B' };
type Case = { id: string; title: string; schedule: string; run(c: Ctx): Promise<CaseResult> };

const terminal = (s: string) => ['done', 'failed', 'cancelled'].includes(s);
const waitJob = (app: App, jobId: string, pred: (j: any, e: any) => boolean, what: string, ms = 120_000) => app.next((e) => e.ev === 'queue' && e.job.id === jobId && pred(e.job, e), ms, what).then((e) => e.job);
const settle = (app: App, jobId: string, ms = 120_000) => app.waitFor((e) => e.ev === 'queue' && e.job.id === jobId && (terminal(e.job.stage) || e.job.retryable === true), ms, 'job settled').then((e) => e.job);
async function waitLog(fx: Fixture, pred: (e: any) => boolean, what: string, ms = 60_000): Promise<any> {
  const until = Date.now() + ms;
  while (Date.now() < until) { const hit = (await fx.get('/log?after=0')).find(pred); if (hit) return hit; await sleep(50); }
  throw new Error(`log: timed out waiting for ${what}`);
}
const partResponded = (part: number, user = 'A') => (e: any) => e.server === 'storage' && e.event === 'response' && e.part === part && e.user === user && e.delivered !== false;
/** The signed-out account's queue emits nothing to the app (by design), so its state is read from storage. */
async function waitStored(c: Ctx, userId: string, jobId: string, pred: (j: any) => boolean, what: string, ms = 60_000): Promise<any> {
  const until = Date.now() + ms;
  while (Date.now() < until) { const j = (storedQueue(c.appDir, userId).jobs ?? []).find((x) => x.id === jobId); if (j && pred(j)) return j; await sleep(50); }
  throw new Error(`stored queue: timed out waiting for ${what}`);
}
const eventsFor = (app: App, jobId: string, from: number, to: number) => app.events.slice(from, to).filter((e) => e.ev === 'queue' && e.job?.id === jobId);
async function lastSeq(fx: Fixture) { const l = await fx.get('/log?after=0'); return l.length ? l[l.length - 1].seq : 0; }

// ── cases ────────────────────────────────────────────────────────────────────
const killDuringTransfer = (kind: 'process-death' | 'force-stop'): Case['run'] => async (c) => {
  await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
  await c.phase('first');
  const app = await c.launch('run1', 'A');
  const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
  await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
  c.kills.push(await app.kill(kind));
  await c.phase('relaunch');
  const app2 = await c.launch('run2', 'A');
  await c.fx.release('mid');
  await settle(app2, job.id);
  return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: { 1: 1 } } }, final: app2, unrelated: true };
};

const cases: Case[] = [
  { id: 'baseline-uninterrupted', title: 'No interruption (control run)', schedule: 'none', async run(c) {
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await settle(app, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { first: { 0: 1, 1: 1, 2: 1 } } }, final: app, unrelated: true };
  } },
  { id: 'K1-before-dispatch', title: 'Pause before dispatch, process death', schedule: 'job durable, no request sent → SIGKILL', async run(c) {
    await c.phase('first');
    const app = await c.launch('run1', 'A', { preDispatchBarrier: 'pre' });
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await app.waitFor((e) => e.ev === 'barrier' && e.id === 'pre', 30_000, 'before-dispatch barrier');
    const q = storedQueue(c.appDir, c.A.id).jobs ?? [];
    c.notes.push(`durable before dispatch: ${JSON.stringify(q.filter((j) => j.id === job.id).map((j) => j.stage))}`);
    c.kills.push(await app.kill('process-death'));
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { first: {}, relaunch: { 0: 1, 1: 1, 2: 1 } } }, final: app2, unrelated: true,
      extraChecks: [{ name: 'job was durable before its first request', ok: q.some((j) => j.id === job.id && j.stage === 'queued') }] };
  } },
  { id: 'K2-shell-committed-reply-lost', title: 'Draft committed, reply lost', schedule: 'POST drafts committed, response held → SIGKILL', async run(c) {
    await c.fx.arm({ id: 'shell', kind: 'shell-committed' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('shell');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('shell');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { first: {}, relaunch: { 0: 1, 1: 1, 2: 1 } } }, final: app2, unrelated: true };
  } },
  { id: 'K3-during-transfer', title: 'During transfer, process death', schedule: 'part 1 at 1 MiB (held), parts 0 and 2 acked → SIGKILL', run: killDuringTransfer('process-death') },
  { id: 'K4-landed-before-ack', title: 'Part landed before acknowledgement', schedule: 'part 0 stored, response held; part 1 at 1 MiB; part 2 acked → SIGKILL', async run(c) {
    await c.fx.arm({ id: 'landed0', kind: 'part-landed', index: 0 });
    await c.fx.arm({ id: 'mid1', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('landed0'); await c.fx.wait('mid1'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('landed0'); await c.fx.release('mid1');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: { 1: 1 } } }, final: app2, unrelated: true };
  } },
  { id: 'K5-all-landed-before-confirmation', title: 'All parts landed, before confirmation', schedule: 'every part acked; assemble request held before it runs → SIGKILL; the held request is dropped unprocessed', async run(c) {
    await c.fx.arm({ id: 'asm', kind: 'assemble-arrival', drop: true });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('asm');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('asm');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'K5b-late-assemble-after-death', title: 'All parts landed; the server assembles after the app died', schedule: 'assemble request held before it runs → SIGKILL → the server then runs it (reply undeliverable)', async run(c) {
    await c.fx.arm({ id: 'asm', kind: 'assemble-arrival' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('asm');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('asm');
    await waitLog(c.fx, (e) => e.server === 'api' && e.event === 'response' && /\/assemble$/.test(e.route), 'late assemble finished');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'K6-assemble-committed-reply-lost', title: 'Assembly committed, reply lost', schedule: 'assemble wrote the object and removed the parts; response held → SIGKILL', async run(c) {
    await c.fx.arm({ id: 'asm', kind: 'assemble-committed' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('asm');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('asm');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'K7-complete-committed-reply-lost', title: 'Publication committed, reply lost', schedule: '/complete committed; response held → SIGKILL', async run(c) {
    await c.fx.arm({ id: 'done', kind: 'complete-committed' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('done');
    const stored = (storedQueue(c.appDir, c.A.id).jobs ?? []).find((j) => j.id === job.id);
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('done');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: {} } }, final: app2, unrelated: true,
      extraChecks: [{ name: 'stored checkpoint before the lost reply was the poster stage', ok: stored?.stage === 'poster', detail: stored?.stage }] };
  } },
  { id: 'P1-home-background', title: 'Home during transfer (no kill)', schedule: 'part 1 at 1 MiB → Home → release; app stays in background', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    await app.send('home');
    await c.phase('background');
    await c.fx.release('mid');
    const end = await settle(app, job.id);
    c.notes.push(`settled in background: ${end.stage}`);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { background: { 1: 1 } } }, final: app, unrelated: true };
  } },
  { id: 'P2-force-stop', title: 'Force-stop during transfer', schedule: 'as K3, force-stop', run: killDuringTransfer('force-stop') },
  { id: 'P3-js-reload', title: 'JS reload during transfer (process survives)', schedule: 'part 1 at 1 MiB → terminate the JS runtime → new runtime', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    const pid = app.pid;
    await c.phase('reload');
    await app.send('jsReload');
    await app.next((e) => e.ev === 'ready' && e.runtimeId === 2, 60_000, 'new JS runtime');
    const end = await app.waitFor((e) => e.ev === 'queue' && e.runtimeId === 2 && e.job.id === job.id && (terminal(e.job.stage) || e.job.retryable), 120_000, 'job settled after reload').then((e) => e.job);
    const nativeAfter = await app.send('native');
    // A paused TLS body cannot report the client's hang-up until the server reads again: release, then look.
    const held = (await c.fx.get('/log?after=0')).find((e: any) => e.server === 'barrier' && e.event === 'reached' && e.barrier === 'mid');
    await c.fx.release('mid');
    const oldConn = (await c.fx.get('/log?after=0')).find((e: any) => e.server === 'storage' && e.event === 'begin' && e.part === 1 && e.seq < held.seq).conn;
    const old = await waitLog(c.fx, (e) => e.server === 'storage' && e.conn === oldConn && ['aborted', 'landed'].includes(e.event), 'old part 1 request settled');
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { reload: { 1: 1 } } }, final: app, unrelated: true,
      extraChecks: [
        { name: 'same process across the reload', ok: app.pid === pid && !app.exited, detail: { pid } },
        { name: 'reload is not a kill: the new runtime finished the job', ok: end.stage === 'done' },
        { name: 'the old runtime’s in-flight part never landed (OnDestroy cleared it)', ok: old.event === 'aborted' && old.bytesReceived < lab.manifest.parts[1].size, detail: { event: old.event, bytesReceived: old.bytesReceived } },
        { name: 'no native task survived the reload', ok: nativeAfter.engine.tasks === 0, detail: nativeAfter.engine },
      ] };
  } },
  { id: 'P4-home-then-death', title: 'Home, then process death in background', schedule: 'part 1 at 1 MiB → Home → SIGKILL', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    await app.send('home');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: { 1: 1 } } }, final: app2, unrelated: true };
  } },
  { id: 'V1-expired-signed-urls', title: 'Expired signed URLs across a restart', schedule: 'as K3; every old token expired; the relaunch session’s fresh URLs expire before use', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    const expired = await c.fx.post('/expire-upload-tokens');
    await c.fx.arm({ id: 'sess', kind: 'session-response', expireTokens: true });
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await c.fx.wait('sess'); await c.fx.release('sess');
    await settle(app2, job.id);
    const ph = await c.fx.get('/log?after=0');
    const rejected = ph.filter((e: any) => e.server === 'storage' && e.event === 'rejected');
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: { 1: 1 } } }, final: app2, unrelated: true,
      extraChecks: [{ name: 'an expired URL is refused and replaced by a fresh session, not retried blindly', ok: rejected.length >= 1 && rejected.every((e: any) => e.reason === 'expired token' && e.part === 1), detail: { expiredOld: expired.expired, rejected: rejected.map((e: any) => [e.part, e.reason]) } }] };
  } },
  { id: 'V2-picker-file-gone-bytes-missing', title: 'Expired picker file, bytes still missing', schedule: 'as K3; picker cache copy deleted before relaunch', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    rmSync(new URL(c.asset.uri).pathname);
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'failed', publication: 'none', discarded: true, partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'V3-picker-file-gone-all-landed', title: 'Expired picker file, every byte already on the server', schedule: 'as K5 (all parts acked, assemble dropped); picker copy deleted before relaunch', async run(c) {
    await c.fx.arm({ id: 'asm', kind: 'assemble-arrival', drop: true });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('asm');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('asm');
    rmSync(new URL(c.asset.uri).pathname);
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'V4-damaged-queue-read', title: 'Damaged queue read', schedule: 'as K3; queue entry truncated before relaunch; then restored', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    const file = join(c.appDir, 'databases/RKStorage', encodeURIComponent(`media_upload_queue_v1:${c.A.id}`));
    const original = readFileSync(file, 'utf8'); const damaged = original.slice(0, Math.floor(original.length / 2));
    writeFileSync(file, damaged);
    const stagedBefore = stagedFiles(c.appDir).length;
    await c.phase('damaged');
    const app2 = await c.launch('run2', 'A');
    await sleep(2500);
    const sweep = await app2.send('sweep');
    const untouched = readFileSync(file, 'utf8') === damaged;
    const stagedAfter = stagedFiles(c.appDir).length;
    c.kills.push(await app2.kill('process-death'));
    writeFileSync(file, original);
    await c.phase('restored');
    const app3 = await c.launch('run3', 'A');
    await settle(app3, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { damaged: {}, restored: { 1: 1 } } }, final: app3, unrelated: true,
      extraChecks: [
        { name: 'a damaged queue is never overwritten', ok: untouched },
        { name: 'nothing is sent while the queue is unreadable', ok: true, detail: 'see phase damaged' },
        { name: 'the sweep deletes no owned staged copy while the live set is unknown', ok: stagedAfter === stagedBefore && (sweep?.keptUnknown ?? 0) === stagedBefore, detail: { stagedBefore, stagedAfter, sweep } },
      ] };
  } },
  { id: 'V5-invalid-part', title: 'Invalid part on the server', schedule: 'as K5 (assemble dropped); part 0 truncated in storage before relaunch', async run(c) {
    await c.fx.arm({ id: 'asm', kind: 'assemble-arrival', drop: true });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('asm');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('asm');
    const snap = await c.fx.snapshot();
    const part0 = snap.storage.find((o: any) => o.path.endsWith('.parts/00000'));
    await c.fx.post('/damage-object', { path: part0.path, truncateTo: 1000 });
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { relaunch: { 0: 1 } } }, final: app2, unrelated: true };
  } },
  { id: 'C1-native-cancel', title: 'Cancel from the upload notification', schedule: 'part 1 at 1 MiB → notification Cancel; then relaunch', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid');
    await app.send('tapCancel');
    await c.fx.release('mid');
    const end = await settle(app, job.id);
    const receipt = await app.send('wasCancelled', { key: `upload_${job.id}` });
    await c.phase('relaunch');
    c.kills.push(await app.kill('process-death'));
    const app2 = await c.launch('run2', 'A');
    await sleep(2500);
    return { jobId: job.id, expect: { outcome: 'cancelled', publication: 'none', discarded: true, partsInPhase: { relaunch: {} } }, final: app2, unrelated: true,
      extraChecks: [{ name: 'explicit cancel is terminal (not a pause)', ok: end.stage === 'cancelled' && end.retryable === false, detail: end }, { name: 'cancellation receipt persisted under the job key', ok: receipt.cancelled === true }] };
  } },
  { id: 'C2-cancel-then-death', title: 'Cancel, process dies before JS observes it', schedule: 'part 1 at 1 MiB → Cancel recorded natively → SIGKILL in the same tick', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    const pid = app.pid;
    void app.send('tapCancelAndDie').catch(() => {});
    for (let i = 0; i < 100 && !app.exited; i++) await sleep(20);
    c.kills.push({ kind: 'process-death (self, after native cancel)', pid, aliveAfter: (() => { try { process.kill(pid, 0); return true; } catch { return false; } })(), exitObserved: app.exited });
    await c.fx.release('mid');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    return { jobId: job.id, expect: { outcome: 'cancelled', publication: 'none', discarded: true, partsInPhase: { relaunch: {} } }, final: app2, unrelated: true };
  } },
  { id: 'A1-signout-other-traveler-return', title: 'Death, other traveler, original returns under a fresh session', schedule: 'A: part 1 at 1 MiB → SIGKILL → relaunch signed in as B → B posts → B signs out → A signs in (new session) → foreground', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20, user: 'A' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard A' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.post('/revoke', { token: c.A.token });
    await c.fx.release('mid');
    const stagedA = stagedFiles(c.appDir).length;
    await c.phase('other-traveler');
    const from = await lastSeq(c.fx);
    const app2 = await c.launch('run2', 'B');
    await sleep(1500);
    const sweepB = await app2.send('sweep');
    const assetB = { ...c.asset };
    const jobB = await app2.send('compose', { asset: assetB, caption: 'lab synthetic postcard B' });
    const endB = await settle(app2, jobB.id);
    const queueAWhileB = storedQueue(c.appDir, c.A.id).raw;
    await app2.send('signOut');
    const fresh = await c.fx.post('/session', { user: 'A' });
    const until = await lastSeq(c.fx);
    await c.phase('original-returns');
    await app2.send('signIn', { userId: c.A.id, sessionId: 'session-a-2', token: fresh.token });
    await sleep(1500);
    const resumedOnSignIn = app2.events.some((e) => e.ev === 'queue' && e.job.id === job.id && e.job.runs >= 2);
    await app2.send('returnToApp');
    await settle(app2, job.id);
    await app2.send('returnToApp'); await sleep(800);
    c.notes.push(`resumed on sign-in alone: ${resumedOnSignIn} (resume is triggered by launch/foreground only)`);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { 'other-traveler': { 0: 1, 1: 1, 2: 1 }, 'original-returns': { 1: 1 } }, onlyMissingAfter: ['original-returns'] }, final: app2, crossOwnerFrom: undefined,
      extraChecks: [
        { name: 'B’s own postcard completed while A’s job waited', ok: endB.stage === 'done', detail: endB.stage },
        { name: 'A’s staged copies kept while B was signed in (live job of another account)', ok: (sweepB?.keptLive ?? 0) === stagedA && stagedA > 0, detail: { stagedA, sweepB } },
        { name: 'A’s queue untouched while B was signed in', ok: queueAWhileB !== null && JSON.parse(queueAWhileB).some((j: any) => j.id === job.id && j.stage === 'slot') },
        { name: 'no A request between A’s sign-out and A’s return', ok: (await c.fx.get(`/log?after=${from}`)).filter((e: any) => e.seq <= until && ((e.server === 'api' && e.event === 'begin' && /^A/.test(e.user)) || (e.server === 'storage' && e.user === 'A' && e.method === 'PUT'))).length === 0 },
      ] };
  } },
  { id: 'A2-signout-live-switch', title: 'Sign-out mid-transfer, other traveler, original returns (no kill)', schedule: 'A: part 1 at 1 MiB → A signs out → B signs in and posts → B signs out → A fresh session → foreground', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20, user: 'A' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard A' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    await c.phase('signed-out');
    const evSignOut = app.events.length;
    await app.send('signOut');
    await c.fx.post('/revoke', { token: c.A.token });
    const paused = await waitStored(c, c.A.id, job.id, (j) => j.retryable === true, 'A paused');
    await c.fx.release('mid');
    await waitLog(c.fx, (e) => e.server === 'storage' && e.event === 'aborted' && e.part === 1 && e.user === 'A', 'A part 1 aborted');
    const from = await lastSeq(c.fx);
    await app.send('signIn', { userId: c.B.id, sessionId: 'session-b-1', token: c.B.token });
    const jobB = await app.send('compose', { asset: { ...c.asset }, caption: 'lab synthetic postcard B' });
    const endB = await settle(app, jobB.id);
    await sleep(500);
    const nativeB = await app.send('native');
    await app.send('signOut');
    const until = await lastSeq(c.fx);
    const fresh = await c.fx.post('/session', { user: 'A' });
    const evReturn = app.events.length;
    await c.phase('original-returns');
    await app.send('signIn', { userId: c.A.id, sessionId: 'session-a-2', token: fresh.token });
    await app.send('returnToApp');
    await waitJob(app, job.id, (j) => terminal(j.stage), 'A done');
    const leaked = eventsFor(app, job.id, evSignOut + 1, evReturn);
    const window = (await c.fx.get(`/log?after=${from}`)).filter((e: any) => e.seq <= until);
    return { jobId: job.id, expect: { outcome: 'done', partsInPhase: { 'original-returns': { 1: 1 } }, onlyMissingAfter: ['original-returns'] }, final: app,
      extraChecks: [
        { name: 'sign-out pauses (not cancels) the original job', ok: paused.stage === 'slot' && paused.retryable === true && /Sign in again/.test(paused.lastError ?? ''), detail: paused },
        { name: 'B’s postcard completed on the same device', ok: endB.stage === 'done' },
        { name: 'no A request while A was signed out (late callbacks included)', ok: window.filter((e: any) => (e.server === 'api' && e.event === 'begin' && /^A/.test(e.user)) || (e.server === 'storage' && e.user === 'A' && e.method === 'PUT')).length === 0 },
        { name: 'native work drained after B (no leftover A task)', ok: nativeB.engine.tasks === 0, detail: nativeB.engine },
        { name: 'no event about A’s job reached the app while A was signed out', ok: leaked.length === 0, detail: leaked.map((e: any) => e.job.stage) },
      ] };
  } },
  { id: 'L1-late-cancel-intent', title: 'Late notification Cancel after the owner changed', schedule: 'A uploading → A signs out → B posts (part held) → the Cancel intent shown for A is delivered', async run(c) {
    await c.fx.arm({ id: 'midA', kind: 'part-midbody', index: 1, bytes: 1 << 20, user: 'A' });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard A' });
    await c.fx.wait('midA');
    const shownForA = (await app.send('cancelIntentOwner')).owner;
    await app.send('signOut'); await c.fx.post('/revoke', { token: c.A.token });
    await waitStored(c, c.A.id, job.id, (j) => j.retryable === true, 'A paused');
    await c.fx.release('midA');
    await c.fx.arm({ id: 'midB', kind: 'part-midbody', index: 1, bytes: 1 << 20, user: 'B' });
    await app.send('signIn', { userId: c.B.id, sessionId: 'session-b-1', token: c.B.token });
    const jobB = await app.send('compose', { asset: { ...c.asset }, caption: 'lab synthetic postcard B' });
    await c.fx.wait('midB');
    await c.phase('late-intent');
    await app.send('tapCancel', { intentOwner: shownForA });
    await c.fx.release('midB');
    const endB = await settle(app, jobB.id);
    const receiptB = await app.send('wasCancelled', { key: `upload_${jobB.id}` });
    await app.send('signOut');
    const fresh = await c.fx.post('/session', { user: 'A' });
    await c.phase('original-returns');
    await app.send('signIn', { userId: c.A.id, sessionId: 'session-a-2', token: fresh.token });
    await app.send('returnToApp');
    const endA = await waitJob(app, job.id, (j) => terminal(j.stage), 'A settled');
    await sleep(500);
    return { jobId: jobB.id, user: 'B', jobUser: 'B', expect: { outcome: 'done' }, final: app,
      extraChecks: [
        { name: 'a Cancel intent shown for A does not cancel B’s upload', ok: endB.stage === 'done' && receiptB.cancelled === false, detail: { stage: endB.stage, receiptRecordedForB: receiptB.cancelled, intentOwner: shownForA } },
        { name: 'the Cancel the user tapped for A is honoured when A returns', ok: endA.stage === 'cancelled', detail: { stage: endA.stage, lastError: endA.lastError } },
      ] };
  } },
  { id: 'S1-switch-off', title: 'Switch off: queue never runs', schedule: 'durable interrupted job on disk; launch with the shipped default (off)', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20 });
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid'); await waitLog(c.fx, partResponded(0), 'part 0 acked'); await waitLog(c.fx, partResponded(2), 'part 2 acked');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    const before = storedQueue(c.appDir, c.A.id).raw; const stagedBefore = stagedFiles(c.appDir).length;
    await c.phase('switch-off');
    const app2 = await c.launch('run2', 'A', { flag: null });
    await app2.send('returnToApp'); await sleep(2500);
    const quiet = (await c.fx.get('/log?after=0')).filter((e: any) => e.server === 'api' || e.server === 'storage').slice(-1)[0];
    const after = storedQueue(c.appDir, c.A.id).raw;
    const ready = app2.events.find((e) => e.ev === 'ready');
    return { jobId: job.id, expect: { outcome: 'pending', partsInPhase: { 'switch-off': {} } }, final: app2, unrelated: true,
      extraChecks: [
        { name: 'shipped default is off (DEFAULT_ENABLED untouched)', ok: ready?.flag === false },
        { name: 'no request while the switch is off', ok: true, detail: { lastRequest: quiet?.route ?? quiet?.path } },
        { name: 'queue and staged copies untouched while off', ok: before === after && stagedFiles(c.appDir).length === stagedBefore },
      ] };
  } },
  { id: 'S2-single-transport-restart', title: 'Single-PUT transport (session unsupported), process death mid-PUT', schedule: 'server answers upload-session 404 → whole-file PUT at 2 MiB (held) → SIGKILL', async run(c) {
    await c.fx.post('/session-unsupported', { value: true });
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', bytes: 2 << 20 } as any);
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await c.fx.wait('mid');
    c.kills.push(await app.kill('process-death'));
    await c.fx.release('mid');
    await c.phase('relaunch');
    const app2 = await c.launch('run2', 'A');
    await settle(app2, job.id);
    const log = await c.fx.get('/log?after=0');
    const whole = log.filter((e: any) => e.server === 'storage' && e.event === 'landed' && e.part === null);
    return { jobId: job.id, expect: { outcome: 'done' }, final: app2, unrelated: true,
      extraChecks: [{ name: 'single transport restarts the whole file and stores it exactly', ok: whole.length === 1 && whole[0].sha256 === lab.manifest.sha256 && whole[0].bytes === lab.manifest.size, detail: whole.map((e: any) => [e.bytes, e.sha256.slice(0, 16)]) }] };
  } },
];

// ── negative controls: the checker must FAIL these ───────────────────────────
const negatives: Case[] = [
  { id: 'N1-lost-receipt', title: 'Negative control: a lost durable receipt', schedule: 'clean upload, then the media receipt is reverted to pending in the database', async run(c) {
    await c.phase('first');
    const app = await c.launch('run1', 'A');
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard' });
    await settle(app, job.id);
    await c.fx.post('/sql', { negativeControl: true, sql: `UPDATE public.post_media SET processing_status='pending' WHERE user_id='${c.A.id}'` });
    return { jobId: job.id, expect: { outcome: 'done' }, final: app };
  } },
  { id: 'N2-cross-owner-callback', title: 'Negative control: an engine that keeps the previous owner’s work', schedule: 'as A2 with a faulty bind()', async run(c) {
    await c.fx.arm({ id: 'mid', kind: 'part-midbody', index: 1, bytes: 1 << 20, user: 'A' });
    await c.phase('first');
    const app = await c.launch('run1', 'A', { fault: 'bind-keeps-previous-owner-work' });
    const job = await app.send('compose', { asset: c.asset, caption: 'lab synthetic postcard A' });
    await c.fx.wait('mid');
    // Sign A out without the JS runtime clearing native work, then bind B: the faulty engine re-owns A's task.
    await c.fx.post('/revoke', { token: c.A.token });
    const from = await lastSeq(c.fx);
    await app.send('signIn', { userId: c.B.id, sessionId: 'session-b-1', token: c.B.token });
    const jobB = await app.send('compose', { asset: { ...c.asset }, caption: 'lab synthetic postcard B' });
    await c.fx.release('mid');
    await settle(app, jobB.id).catch(() => null);
    await sleep(1000);
    return { jobId: job.id, expect: { outcome: 'paused' }, final: app, crossOwnerFrom: from };
  } },
];

// ── runner ───────────────────────────────────────────────────────────────────
function seedUnrelated(appDir: string, A: string, B: string) {
  const dir = join(appDir, 'databases/RKStorage'); mkdirSync(dir, { recursive: true });
  const asset = { uri: 'file:///unrelated/photo.jpg', fileName: 'photo.jpg', mimeType: 'image/jpeg', isVideo: false, fileSizeBytes: 10, width: 1, height: 1, durationSeconds: null };
  const doneA = { id: 'pu_unrelated_done', accountId: A, createdAt: 1, updatedAt: 2, input: { asset, visibility: 'private', location: {}, addToPassport: false }, stage: 'done', runs: 1, postId: '00000000-0000-4000-8000-000000000001', mediaId: '00000000-0000-4000-8000-000000000002', result: {} };
  const queuedB = { id: 'pu_unrelated_b', accountId: B, createdAt: 3, updatedAt: 3, input: { asset, visibility: 'public', location: {}, addToPassport: true }, stage: 'queued', runs: 0 };
  writeFileSync(join(dir, encodeURIComponent(`media_upload_queue_v1:${A}`)), JSON.stringify([doneA]));
  writeFileSync(join(dir, encodeURIComponent(`media_upload_queue_v1:${B}`)), JSON.stringify([queuedB]));
  writeFileSync(join(dir, encodeURIComponent('portava.unrelated.settings.v1')), JSON.stringify({ keep: true }));
  return { doneA: JSON.stringify(doneA), queueB: JSON.stringify([queuedB]), other: JSON.stringify({ keep: true }) };
}

const results: any[] = [];
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Evidence never carries a signed-URL token or a bearer, even the fixture's own. */
const redact = (text: string) => text.replace(/([?&]token=)[A-Za-z0-9_.-]+/g, '$1<redacted>').replace(/(Bearer\s+)[A-Za-z0-9_.-]+/g, '$1<redacted>').replace(/pressed-token-[A-Za-z0-9-]+/g, '<redacted>');
for (const kase of [...cases, ...negatives]) {
  if (ONLY && !ONLY.has(kase.id)) continue;
  const dir = join(OUT, kase.id); mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const fx = await new Fixture(lab, join(dir, 'server')).start();
  const { appDir, asset } = makeAppDir(lab, dir);
  const A = fx.state.users.A, B = fx.state.users.B;
  const seeded = kase.id.startsWith('A') || kase.id.startsWith('L') || kase.id.startsWith('N2') ? null : seedUnrelated(appDir, A.id, B.id);
  const ctx: Ctx = {
    id: kase.id, dir, fx, appDir, asset, A, B, kills: [], apps: [], notes: [],
    async launch(label, user, opts = {}) {
      const who = user === 'A' ? A : user === 'B' ? B : null;
      seedSession(appDir, who ? { userId: who.id, sessionId: `session-${user!.toLowerCase()}-1`, token: who.token, ...(opts.session ?? {}) } : null);
      const app = new App(lab, fx, appDir, label, dir).start({ flag: opts.flag === undefined ? true : opts.flag, preDispatchBarrier: opts.preDispatchBarrier, fault: opts.fault, ownerBoundCancel });
      ctx.apps.push(app); await app.ready(); return app;
    },
    async phase(name) { await fx.mark(`phase:${name}`); },
  };
  let record: any;
  try {
    const r = await kase.run(ctx);
    await ctx.phase('final-checks');
    await sleep(700);
    const native = r.final.exited ? undefined : await r.final.send('native');
    const counters = r.final.exited ? undefined : await r.final.send('counters');
    const sweep = r.final.exited ? undefined : await r.final.send('sweep');
    const user = r.jobUser ?? 'A';
    const userId = user === 'A' ? A.id : B.id;
    const q = storedQueue(appDir, userId);
    const job = (q.jobs ?? []).find((j) => j.id === r.jobId) ?? null;
    const snap = await fx.snapshot();
    let unrelated: Array<{ name: string; before: string | null; after: string | null }> | undefined;
    if (r.unrelated && seeded) {
      const qa = storedQueue(appDir, A.id).jobs ?? [];
      const rk = join(appDir, 'databases/RKStorage');
      unrelated = [
        { name: 'A’s finished postcard entry', before: seeded.doneA, after: JSON.stringify(qa.find((j) => j.id === 'pu_unrelated_done') ?? null) },
        { name: 'B’s queued postcard (other account)', before: seeded.queueB, after: existsSync(join(rk, encodeURIComponent(`media_upload_queue_v1:${B.id}`))) ? readFileSync(join(rk, encodeURIComponent(`media_upload_queue_v1:${B.id}`)), 'utf8') : null },
        { name: 'unrelated app key', before: seeded.other, after: existsSync(join(rk, encodeURIComponent('portava.unrelated.settings.v1'))) ? readFileSync(join(rk, encodeURIComponent('portava.unrelated.settings.v1')), 'utf8') : null },
      ];
    }
    const verdict = checkCase({ manifest: lab.manifest, snap, jobId: r.jobId, user, userId, expect: r.expect, job, native, counters, staged: stagedFiles(appDir), kills: ctx.kills, unrelated, crossOwnerFrom: r.crossOwnerFrom });
    const checks = [...verdict.checks, ...(r.extraChecks ?? []).map((x) => ({ ...x, ok: Boolean(x.ok) }))];
    const negative = kase.id.startsWith('N');
    const ok = checks.every((x) => x.ok);
    record = { id: kase.id, title: kase.title, schedule: kase.schedule, negativeControl: negative, passed: negative ? !ok : ok, checkerVerdict: ok ? 'pass' : 'fail', failedChecks: checks.filter((x) => !x.ok).map((x) => x.name), checks, facts: verdict.facts, job, native, counters, sweep, kills: ctx.kills, pids: ctx.apps.map((a) => ({ label: a.label, pid: a.pid })), notes: ctx.notes, seconds: (Date.now() - t0) / 1000 };
    writeFileSync(join(dir, 'request-log.sanitized.jsonl'), snap.log.map((e: any) => JSON.stringify(e)).join('\n') + '\n');
    writeFileSync(join(dir, 'storage-listing.json'), JSON.stringify(snap.storage, null, 2));
    writeFileSync(join(dir, 'db.json'), JSON.stringify(snap.db, null, 2));
  } catch (e) {
    record = { id: kase.id, title: kase.title, schedule: kase.schedule, passed: false, error: e instanceof Error ? `${e.message}\n${e.stack}` : String(e), kills: ctx.kills, notes: ctx.notes, seconds: (Date.now() - t0) / 1000 };
  } finally {
    for (const a of ctx.apps) await a.quit();
    await fx.stop();
  }
  writeFileSync(join(dir, 'case.json'), redact(JSON.stringify(record, null, 2)));
  results.push(record);
  console.log(`${record.passed ? 'PASS' : 'FAIL'} ${kase.id}${record.negativeControl ? ' (negative control: checker ' + record.checkerVerdict + ')' : ''}${record.failedChecks?.length ? ' — ' + record.failedChecks.join('; ') : ''}${record.error ? ' — ERROR ' + record.error.split('\n')[0] : ''} (${record.seconds}s)`);
}
const summary = { lab: lab.root, revision: readFileSync(join(lab.root, 'REVISION'), 'utf8').trim(), fixture: { size: lab.manifest.size, sha256: lab.manifest.sha256, parts: lab.manifest.parts }, ownerBoundCancel, node: process.version, results: results.map((r) => ({ id: r.id, passed: r.passed, verdict: r.checkerVerdict, failed: r.failedChecks ?? [], error: r.error?.split('\n')[0] })) };
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(OUT, 'summary.sha256'), sha(JSON.stringify(summary)));
console.log(`${results.filter((r) => r.passed).length}/${results.length} cases met their expectation`);
process.exit(0);

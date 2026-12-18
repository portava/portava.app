/**
 * The app's JavaScript runtime (a worker thread, so a "JS reload" is a fresh
 * realm while the native model on the main thread survives).
 *
 * Loaded UNMODIFIED from src/: postcardUploadDevice (deviceQueueRuntime,
 * deviceDeps, installPostcardUploadResume, sweepOrphanedStagedParts),
 * uploadHttp, backgroundTransfer (loadExpoFs, putPartsInBackground),
 * androidBackgroundUpload, uploadLifetime, postcardUploadQueue,
 * postcardUploadPipeline, resumableUpload, uploadRetry, observedOwnerSnapshot,
 * discoveryViewerScope, accountId, uploadTransportFlag.
 */
import { workerData } from 'node:worker_threads';
import { APP_DIR, commands, counters, post } from './stubs/bridge.ts';
import * as sessionState from './stubs/session-state.ts';
import { armPreDispatch } from './stubs/messaging-owner-request.ts';

const SRC = new URL('../../../../src/', import.meta.url);
const load = <T>(p: string): Promise<T> => import(new URL(p, SRC).href) as Promise<T>;

sessionState.initialize();
const flag = await load<typeof import('../../../../src/services/media/uploadTransportFlag.ts')>('services/media/uploadTransportFlag.ts');
// The existing test configuration seam. DEFAULT_ENABLED in the source stays false.
flag._setTestResumableUploadFlag(workerData.flag === true ? true : workerData.flag === false ? false : null);
if (workerData.preDispatchBarrier) armPreDispatch(workerData.preDispatchBarrier, workerData.preDispatchSkip ?? 0);

const device = await load<typeof import('../../../../src/services/media/postcardUploadDevice.ts')>('services/media/postcardUploadDevice.ts');
const queueModule = await load<typeof import('../../../../src/services/media/postcardUploadQueue.ts')>('services/media/postcardUploadQueue.ts');
const accountId = await load<typeof import('../../../../src/services/accountId.ts')>('services/accountId.ts');
const { AppState } = await import('react-native');

const summary = (j: any) => ({ id: j.id, accountId: j.accountId, stage: j.stage, runs: j.runs, retryable: j.retryable ?? false, lastError: j.lastError ?? null, transport: j.transport ?? null, postId: j.postId ?? null, mediaId: j.mediaId ?? null, completionUncertain: j.completionUncertain ?? false });
let queueSubscribed = false;
async function watchQueue() {
  if (queueSubscribed) return; queueSubscribed = true;
  const q = await queueModule.getPostcardUploadQueue();
  q.subscribe((e) => post({ type: 'queue', job: summary(e.job), paused: e.paused ?? false, progress: typeof e.progress === 'number' ? Math.round(e.progress * 1000) / 1000 : null }));
}

// app/_layout.tsx:407 — the relaunch owner, exactly as the app installs it.
const uninstall = device.installPostcardUploadResume(AppState);
if (flag.isResumableMediaUploadEnabled()) await watchQueue();

commands.set('compose', async (a: { asset: any; caption?: string; visibility?: 'public' | 'private' | 'trip_only' }) => {
  // PostcardComposer.postThroughQueue: capture the local account, then enqueue under it.
  await watchQueue();
  const owner = accountId.captureLocalAccount();
  const q = await queueModule.getPostcardUploadQueue();
  const job = await q.enqueue({ asset: a.asset, caption: a.caption, visibility: a.visibility ?? 'private', location: {}, addToPassport: true }, owner ?? undefined);
  return job ? summary(job) : null;
});
commands.set('cancelJob', async (a: { id: string }) => { (await queueModule.getPostcardUploadQueue()).cancel(a.id); return true; });
commands.set('list', async () => (await (await queueModule.getPostcardUploadQueue()).list()).map(summary));
commands.set('signIn', async (a: sessionState.Session) => { sessionState.signIn(a); return true; });
commands.set('signOut', async () => { sessionState.signOut(); return true; });
commands.set('sweep', async () => device.sweepOrphanedStagedParts());
commands.set('resume', async () => { await (await queueModule.getPostcardUploadQueue()).resumePending(); return true; });
commands.set('armPreDispatch', async (a: { id: string; skip?: number }) => { armPreDispatch(a.id, a.skip ?? 0); return true; });
commands.set('counters', async () => ({
  ...counters,
  activeResources: process.getActiveResourcesInfo().reduce<Record<string, number>>((acc, r) => { acc[r] = (acc[r] ?? 0) + 1; return acc; }, {}),
}));
commands.set('uninstall', async () => { uninstall(); return true; });
post({ type: 'ready', runtimeId: workerData.runtimeId, appDir: APP_DIR, flag: flag.isResumableMediaUploadEnabled() });

import { newClientEventId } from '../clientEventId.ts';
import type { ComposerOutcomeEvent } from '../composerOutcome.ts';
/**
 * postcardUploadPipeline — the postcard upload as a RESUMABLE sequence of
 * stages, each recorded before the next begins (Media spec §37 "Upload
 * resume / retry" and "Background upload").
 *
 *   queued → shell → slot → bytes → poster → done
 *     shell   POST /postcards                       (the post row)
 *     slot    POST /postcards/:id/media/upload-url  (the reserved post_media slot)
 *     bytes   resumable parts (resumableUpload.ts), or ONE signed PUT while that
 *             is off or the server cannot run it — retried by uploadRetry.ts
 *     poster  a device-extracted frame for a video (fail-soft)
 *     done    POST .../complete                     (server verifies, scrubs, probes)
 *
 * Every stage that succeeds is PERSISTED (deps.persist) before the next one
 * starts, so a job interrupted anywhere — screen closed, app backgrounded, app
 * killed — is re-entered at the stage it reached, holding the ids it already
 * has. Re-entry at `bytes` is where resumability pays: the slot IS the resume
 * token, and the session lists what Storage already holds.
 *
 * A RETRYABLE failure (the network, a 5xx, a 429) leaves the job at its stage
 * with `retryable: true` — paused, not failed — for the next run. A REFUSAL
 * fails the job and discards the post shell, exactly as the composer always
 * has: an empty postcard is never left on the author's profile.
 *
 * Pure orchestration; every effect is injected. No react-native import.
 */
import type { NormalizedAsset } from './mediaProcessing.ts';
import type { FileLike, ResumableEnv, ResumableTransport } from './resumableUpload.ts';
import { abandonSlotSession, checkSlotStored, uploadSlotResumable } from './resumableUpload.ts';
import { DEFAULT_RETRY, withRetry } from './uploadRetry.ts';

export type PostcardUploadStage =
  | 'queued'
  | 'shell'
  | 'slot'
  | 'bytes'
  | 'poster'
  | 'verified'
  | 'done'
  | 'failed'
  | 'cancelled';

export const TERMINAL_STAGES: ReadonlySet<PostcardUploadStage> = new Set(['done', 'failed', 'cancelled']);

export interface StampOverlayPayload {
  stampDefinitionId: string;
    printId?: string;
    printRevision?: number;
  style?: 'original' | 'white' | 'dark' | 'watermark';
  x: number;
  y: number;
  scale: number;
  rotation?: number;
  opacity?: number;
}

export interface PostcardUploadInput {
  asset: NormalizedAsset;
  caption?: string;
  visibility: 'public' | 'private' | 'trip_only';
  /** Output of placeToLocationFields — coarse strings, place-level coordinates, ids. */
  location: Record<string, unknown>;
  addToPassport: boolean;
  draftKey?: string;
  /** Original saved draft asset; an encoded upload copy may have a different key. */
  retainedDraftAssetUri?: string;
  trackOutcomes?: boolean;
  stampOverlay?: StampOverlayPayload;
}

export interface PostcardUploadJob {
  id: string;
  /** The account that created the job. A job never runs under another account's session. */
  accountId: string | null;
  createdAt: number;
  updatedAt: number;
  input: PostcardUploadInput;
  stage: PostcardUploadStage;
  postId?: string;
  mediaId?: string;
  uploadUrl?: string;
  bytesUploaded?: boolean;
  fileSizeBytes?: number;
  thumbnailPath?: string | null;
  transport?: 'resumable' | 'single';
  lastError?: string | null;
  /** True while paused on a transient failure; the next run resumes the same stage. */
  retryable?: boolean;
  /** A previous /complete may have landed. Do not offer a new post from this job. */
  completionUncertain?: boolean;
  runs: number;
  cancelRequested?: boolean;
  cleanupPending?: boolean;
  localDraftPending?: boolean;
  localAssetPending?: boolean;
  pendingOutcomes?: ComposerOutcomeEvent[];
  result?: { stampOverlayApplied?: boolean; stampOverlayError?: string; /** 'pending_…': the server holds it. */ postStatus?: string; /** Why others do not see the exact place. */ exactPlaceHidden?: string };
}

/**
 * `retryable` marks a failure that got NO answer, or a 5xx/408/429 — the job
 * pauses at its stage. Absent/false is a refusal — the job fails. Creating the
 * shell and reserving the slot are safe to repeat (an orphaned pending slot is
 * swept server-side); `/complete` is idempotent by the server's own contract.
 */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; retryable?: boolean };

export interface PipelineDeps {
  /** Optional on pure test runtimes; the device binds all effects to one session. */
  isCurrent?(): boolean;
  isCancelled?(): boolean;
  cancel?(): void;
  dispose?(): void;
  /** `operationId` is the durable job id: replaying it returns the original shell, never a second post. */
  createShell(input: PostcardUploadInput, operationId: string): Promise<ApiResult<{ id: string; exactPlaceHidden?: string }>>;
  reserveSlot(postId: string, params: { operationId: string; mimeType: string; fileSizeBytes: number }): Promise<ApiResult<{ mediaId: string; uploadUrl: string }>>;
  readFile(uri: string): Promise<FileLike>;
  resumable: { enabled: boolean; transport: ResumableTransport };
  /** The single signed-URL PUT. Resolves {ok:false, status?} rather than throwing. */
  putWhole(uploadUrl: string, file: FileLike, mimeType: string, onProgress: (f: number) => void): Promise<{ ok: boolean; status?: number | null; message?: string }>;
  extractPoster(videoUri: string): Promise<string | null>;
  uploadPoster(postId: string, mediaId: string, posterUri: string): Promise<string | null>;
  complete(
    postId: string,
    mediaId: string,
    params: {
      mimeType: string;
      photoCapturedAt?: string;
      fileSizeBytes: number;
      durationSeconds?: number;
      width?: number;
      height?: number;
      thumbnailPath?: string;
      stampOverlay?: StampOverlayPayload;
    },
  ): Promise<ApiResult<{ stampOverlayApplied?: boolean; stampOverlayError?: string }>>;
  finishLocalDraft?(job: PostcardUploadJob): Promise<void>;
  releaseUploadAsset?(job: PostcardUploadJob): Promise<void>;
  recordOutcome?(event: ComposerOutcomeEvent): Promise<boolean>;
  publish?(postId: string): Promise<ApiResult<{ postStatus?: string }>>;
  discardShell(postId: string): Promise<void>;
  persist(job: PostcardUploadJob): Promise<void>;
  now(): number;
  env: ResumableEnv;
}

export interface PipelineHooks {
  onProgress?: (fraction: number) => void;
  onStage?: (job: PostcardUploadJob) => void;
  isCancelled?: () => boolean;
}

export function newPostcardUploadJob(
  id: string,
  accountId: string | null,
  input: PostcardUploadInput,
  nowMs: number,
): PostcardUploadJob {
  return { id, accountId, createdAt: nowMs, updatedAt: nowMs, input, stage: 'queued', runs: 0 };
}

/**
 * Advance a job as far as it will go in this run. Returns the job in its new
 * state; the caller persists nothing itself (deps.persist has been called at
 * every transition).
 */
export async function runPostcardUpload(
  start: PostcardUploadJob,
  deps: PipelineDeps,
  hooks: PipelineHooks = {},
): Promise<PostcardUploadJob> {
  let job: PostcardUploadJob = { ...start, runs: start.runs + 1, retryable: false, lastError: null };
  const save = async (patch: Partial<PostcardUploadJob>) => {
    const terminalOutcome = patch.stage === 'done' ? 'published' : patch.stage === 'cancelled' ? 'upload_cancelled' : patch.stage === 'failed' || patch.retryable === true ? 'upload_failed' : null;
    const pendingOutcomes: ComposerOutcomeEvent[] | undefined = job.input.trackOutcomes && terminalOutcome && (patch.stage !== job.stage || patch.retryable) ? [...(job.pendingOutcomes ?? []), {
      event_id: newClientEventId(), version: 1 as const, surface: 'postcard' as const, outcome: terminalOutcome as ComposerOutcomeEvent['outcome'],
      ...(terminalOutcome === 'upload_failed' ? { failure_code: 'unknown' as const } : {}),
    }].slice(-50) : job.pendingOutcomes;
    job = { ...job, ...patch, pendingOutcomes, updatedAt: deps.now() };
    await deps.persist(job);
    if (job.stage !== 'done' || !cancelled()) hooks.onStage?.(job);
  };
  const cancelled = () => job.cancelRequested === true || hooks.isCancelled?.() === true || deps.isCancelled?.() === true;
  const interrupted = () => cancelled() || deps.isCurrent?.() === false;
  const pause = (message: string) => save({ retryable: true, lastError: message });
  const cleanup = async () => {
    if (deps.isCurrent?.() === false) return; // retry under the original account later
    try {
      if (job.postId && job.mediaId && job.transport === 'resumable') {
        await abandonSlotSession({ postId: job.postId, mediaId: job.mediaId }, deps.resumable.transport);
      }
      if (job.postId) await deps.discardShell(job.postId);
      await save({ cleanupPending: false });
    } catch { /* durable intent stays pending until a later explicit/foreground retry */ }
  };
  const releaseUploadAsset = async () => {
    if (!job.localAssetPending || deps.isCurrent?.() === false) return;
    try { await deps.releaseUploadAsset?.(job); await save({ localAssetPending: false }); }
    catch { /* keep the durable cleanup bit for the next foreground */ }
  };
  // The durable poster checkpoint precedes /complete. After restart the
  // server may already have committed, even without a saved response. With a
  // separate publish step (deps.publish) /complete only verifies a private
  // draft, so withdrawing it on cancel or refusal never removes a public post.
  const completionMayHavePublished = !deps.publish && start.stage === 'poster';
  let mayBePublished = completionMayHavePublished;
  const fail = async (message: string) => {
    // Where /complete itself publishes (no separate publish step), a run that
    // resumed at the poster checkpoint may follow a completion that landed
    // without a saved reply: never delete that possibly published post.
    if (completionMayHavePublished) {
      await save({ stage: 'failed', retryable: false, completionUncertain: true, lastError: 'Check your postcards before posting again.', localAssetPending: !!job.input.retainedDraftAssetUri });
      await releaseUploadAsset();
      return;
    }
    await save({ stage: 'failed', retryable: false, lastError: message, cleanupPending: !!job.postId, localAssetPending: !!job.input.retainedDraftAssetUri });
    await cleanup();
    await releaseUploadAsset();
  };
  const cancel = async () => {
    if (mayBePublished) {
      await save({ stage: 'cancelled', cancelRequested: true, retryable: false, lastError: 'Confirmation stopped. Check your postcards before posting again.', localDraftPending: false, localAssetPending: !!job.input.retainedDraftAssetUri });
      await releaseUploadAsset();
      return;
    }
    await save({ stage: 'cancelled', cancelRequested: true, retryable: false, lastError: 'Upload cancelled', cleanupPending: !!job.postId, localDraftPending: false, localAssetPending: !!job.input.retainedDraftAssetUri });
    await cleanup();
    await releaseUploadAsset();
  };

  if (TERMINAL_STAGES.has(job.stage)) {
    if (job.stage === 'done' && cancelled()) { await cancel(); return job; }
    if (job.cleanupPending) await cleanup();
    if (job.stage === 'done' && job.localDraftPending) { await deps.finishLocalDraft?.(job); await save({ localDraftPending: false }); }
    await releaseUploadAsset();
    return job;
  }
  const { asset } = job.input;

  // ── shell ──────────────────────────────────────────────────────────────────
  if (job.stage === 'queued') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    const shell = await deps.createShell(job.input, job.id);
    if (!shell.ok) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancelled() ? cancel() : shell.retryable ? pause(shell.message) : fail(shell.message)); return job; }
    await save({ stage: 'shell', postId: shell.data.id, ...(shell.data.exactPlaceHidden ? { result: { exactPlaceHidden: shell.data.exactPlaceHidden } } : {}) });
  }

  // ── slot ───────────────────────────────────────────────────────────────────
  if (job.stage === 'shell') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    // The slot is reserved for an EXACT size — the resume protocol checks every
    // part against it — so an unreported picker size is resolved from the bytes.
    let size = job.fileSizeBytes ?? asset.fileSizeBytes ?? null;
    if (size == null) {
      try {
        size = (await deps.readFile(asset.uri)).size;
      } catch {
        await fail('The file could not be read.');
        return job;
      }
    }
    const slot = await deps.reserveSlot(job.postId!, { operationId: job.id, mimeType: asset.mimeType, fileSizeBytes: size });
    if (!slot.ok) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancelled() ? cancel() : slot.retryable ? pause(slot.message) : fail(slot.message)); return job; }
    await save({ stage: 'slot', mediaId: slot.data.mediaId, uploadUrl: slot.data.uploadUrl, fileSizeBytes: size });
  }

  // ── bytes ──────────────────────────────────────────────────────────────────
  if (job.stage === 'slot') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    const readLocal = () => deps.readFile(asset.uri);
    const readFailed = async () => {
      if (deps.isCurrent?.() === false) await pause('Sign in again to resume this upload.');
      else if (cancelled()) await cancel();
      else await fail('The original file is no longer on this device.');
    };
    // The picker cache may have expired since the last run. Ask the slot owner
    // first and open the original file only if Storage still needs bytes.
    const size = job.fileSizeBytes;
    let file: FileLike | undefined;
    let landed = false;
    // An earlier run may have stored the whole file without learning it. The
    // server compares the slot's object with the reservation, so ask it before
    // giving the draft up. 'stopped': the job is already paused or cancelled.
    const checkStored = async (): Promise<'stored' | 'missing' | 'stopped'> => {
      const found = await checkSlotStored({ postId: job.postId!, mediaId: job.mediaId! }, deps.resumable.transport, { ...deps.env, isCancelled: interrupted });
      if (deps.isCurrent?.() === false) await pause('Sign in again to resume this upload.');
      else if (cancelled()) await cancel();
      else if (found === 'unknown') await pause('We could not check this upload. It will be checked again.');
      else return found;
      return 'stopped';
    };
    const startedInParts = job.transport === 'resumable' && typeof size === 'number' && Number.isSafeInteger(size) && size > 0;
    let inParts = deps.resumable.enabled;
    if (!(inParts && startedInParts)) {
      try { file = await readLocal(); }
      catch {
        const found = start.stage === 'slot' && !interrupted() ? await checkStored() : 'missing';
        // The switch was on when this upload began: parts that are all stored can be put together without the file.
        if (found === 'missing' && startedInParts && start.stage === 'slot' && !interrupted()) inParts = true;
        else {
          if (found === 'missing') await readFailed();
          if (found !== 'stored') return job;
          landed = true;
        }
      }
    }
    const slot = { postId: job.postId!, mediaId: job.mediaId! };
    if (!landed && inParts && job.transport !== 'single') {
      if (job.transport !== 'resumable') await save({ transport: 'resumable' });
      const r = await uploadSlotResumable(
        slot, file ?? { size: size!, loadForParts: readLocal }, asset.mimeType, deps.resumable.transport,
        { ...deps.env, isCancelled: interrupted },
        hooks.onProgress,
      );
      if (r.ok) landed = true;
      else if ('unsupported' in r && r.unsupported) await save({ transport: 'single' });
      else if (r.cancelled) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancel()); return job; }
      else if (r.retryable) { await pause(r.reason); return job; }
      else {
        if (r.fileMissing && deps.isCurrent?.() !== false) await abandonSlotSession(slot, deps.resumable.transport);
        if (deps.isCurrent?.() === false) await pause('Sign in again to resume this upload.');
        else if (cancelled()) await cancel();
        else await fail(r.reason);
        return job;
      }
    }
    if (!landed) {
      if (!job.uploadUrl) { await fail('No upload URL for this media slot.'); return job; }
      let whole: FileLike;
      try { whole = file ?? await readLocal(); }
      catch { await readFailed(); return job; }
      let triedBefore = start.stage === 'slot'; // an earlier run may have sent to this URL
      let renewed = false;
      while (!landed) {
        const put = await withRetry<true>(async () => {
          const r = await deps.putWhole(job.uploadUrl!, whole, asset.mimeType, (f) => hooks.onProgress?.(f));
          if (r.ok) return { kind: 'done', value: true };
          // A signed-URL PUT that got NO answer, or a 5xx/408/429, is worth another try.
          const s = r.status ?? null;
          if (s == null || s === 408 || s === 429 || (s >= 500 && s <= 599)) return { kind: 'retry', reason: r.message ?? 'upload failed' };
          return { kind: 'fail', reason: r.message ?? `upload failed (HTTP ${s})`, status: s };
        }, { ...DEFAULT_RETRY, ...deps.env.retry, sleep: deps.env.sleep, random: deps.env.random, isCancelled: interrupted });
        if (put.ok) break;
        if (put.cancelled) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancel()); return job; }
        // One PUT has no resume token: on the single transport a paused upload
        // restarts from byte 0 next run, which is exactly why the resumable
        // transport exists.
        if (put.retryable) { await pause(put.reason); return job; }
        // The URL takes one file and expires. After an attempt without an answer,
        // or in a later run, a refusal can mean "already stored" or "too late"
        // rather than "not this file". Ask which; if nothing is stored, reserve
        // one new URL per run. Reuse the same asset key even if the last reply was lost.
        const urlSpent = [400, 401, 403, 409].includes(put.status ?? 0) && (triedBefore || put.attempts > 1);
        const found = urlSpent ? await checkStored() : 'missing';
        if (found === 'stopped') return job;
        if (found === 'stored') break;
        if (!urlSpent || renewed) { await fail(put.reason); return job; }
        const next = await deps.reserveSlot(job.postId!, { operationId: job.id, mimeType: asset.mimeType, fileSizeBytes: whole.size });
        if (!next.ok) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancelled() ? cancel() : next.retryable ? pause(next.message) : fail(next.message)); return job; }
        await save({ mediaId: next.data.mediaId, uploadUrl: next.data.uploadUrl, fileSizeBytes: whole.size });
        renewed = true;
        triedBefore = false;
      }
    }
    hooks.onProgress?.(1);
    await save({ stage: 'bytes', bytesUploaded: true });
  }

  // ── poster (video only; fail-soft) ─────────────────────────────────────────
  if (job.stage === 'bytes') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    let thumbnailPath: string | null = null;
    if (asset.isVideo) {
      const frame = await deps.extractPoster(asset.uri).catch(() => null);
      if (frame) thumbnailPath = await deps.uploadPoster(job.postId!, job.mediaId!, frame).catch(() => null);
    }
    await save({ stage: 'poster', thumbnailPath });
  }

  // ── complete ───────────────────────────────────────────────────────────────
  if (job.stage === 'poster') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    if (!deps.publish) mayBePublished = true;
    const done = await deps.complete(job.postId!, job.mediaId!, {
      mimeType: asset.mimeType,
      ...(!asset.isVideo && asset.photoCapturedAt ? { photoCapturedAt: asset.photoCapturedAt } : {}),
      fileSizeBytes: job.fileSizeBytes ?? asset.fileSizeBytes ?? 1,
      durationSeconds: asset.durationSeconds ?? undefined,
      width: asset.width ?? undefined,
      height: asset.height ?? undefined,
      thumbnailPath: job.thumbnailPath ?? undefined,
      stampOverlay: asset.isVideo ? undefined : job.input.stampOverlay,
    });
    if (!done.ok) { await (deps.isCurrent?.() === false ? pause('Sign in again to resume this upload.') : cancelled() ? cancel() : done.retryable ? pause(done.message) : fail(done.message)); return job; }
    await save({ stage: deps.publish ? 'verified' : 'done', result: { ...job.result, ...done.data } });
    if (cancelled()) { await cancel(); return job; }
  }
  if (job.stage === 'verified') {
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (cancelled()) { await cancel(); return job; }
    const published = await deps.publish!(job.postId!);
    // Cancellation can arrive while the publication acknowledgement is in flight.
    // The server's locked cancellation is also an idempotent withdrawal.
    if (cancelled()) { await cancel(); return job; }
    if (deps.isCurrent?.() === false) { await pause('Sign in again to resume this upload.'); return job; }
    if (!published.ok) { await (published.retryable ? pause(published.message) : fail(published.message)); return job; }
    await save({ stage: 'done', result: { ...job.result, ...published.data }, localDraftPending: !!job.input.draftKey, localAssetPending: !!job.input.retainedDraftAssetUri });
    if (cancelled()) { await cancel(); return job; }
    if (job.localDraftPending) { await deps.finishLocalDraft?.(job); await save({ localDraftPending: false }); }
    await releaseUploadAsset();
  }
  return job;
}

/** A completed upload can still be awaiting moderation or processing.
 * A terminal failure here would discard the private draft. */
export function publicationWait(status: number, body: unknown): string | null {
  if (status !== 409 || !body || typeof body !== 'object') return null;
  const code = (body as { error?: unknown }).error;
  return code === 'media_not_ready' || code === 'held_for_review'
    ? 'Your media is still being processed or reviewed. Your draft is saved. Try publishing again later.'
    : null;
}

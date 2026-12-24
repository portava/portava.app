/**
 * postcardUploadQueue — uploads that belong to the APP, not to the screen that
 * started them (Media spec §37 "Background upload").
 *
 * Before this, `uploadMedia` and the postcard composer ran the whole upload
 * inside the composer's own handler: close the screen, background the app, or
 * lose the process, and the upload — and every byte already sent — was gone.
 *
 * Here a job is written to storage BEFORE its first request and after every
 * stage (postcardUploadPipeline), and a single serial runner drives the jobs:
 *   • the composer can close; the job keeps running (the runner is module-level);
 *   • the app can be backgrounded; each part is an OS background transfer
 *     (backgroundTransfer.ts) and the next foreground resumes the queue;
 *   • the process can die; the next launch resumes each unfinished job at the
 *     stage it reached, and the bytes stage asks the server what already landed.
 *
 * ACCOUNT-SCOPED, fail-closed: jobs are stored under the account that made them
 * and only ever run while that account is signed in. With no resolvable account
 * nothing is enqueued and nothing runs — a job is never executed under another
 * person's session.
 *
 * Multipart transport is gated by uploadTransportFlag. Every effect is injected through
 * QueueRuntime, so this module runs under node:test.
 */
import {
  newPostcardUploadJob,
  runPostcardUpload,
  TERMINAL_STAGES,
  type PipelineDeps,
  type PostcardUploadInput,
  type PostcardUploadJob,
} from './postcardUploadPipeline.ts';
import { newClientEventId } from '../clientEventId.ts';

type QueueOwner = { ownerId: string; isCurrent(): boolean };

export interface QueueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>; /** census-media §37.8: every stored key, so the staged-part sweep can see every account's jobs. Optional: absent ⇒ unknown. */ allKeys?(): Promise<readonly string[]>;
}

export interface QueueRuntime {
  /** Device runtime captures the SDK session before reading persisted state. */
  captureAccount?(): QueueOwner | null;
  storage: QueueStorage;
  accountId(): Promise<string | null>;
  newId(): string;
  now(): number;
  /** The pipeline's effects, minus persistence (the queue owns that). */
  deps(accountId?: string, jobId?: string): Promise<Omit<PipelineDeps, 'persist'>>;
}

export interface QueueEvent {
  job: PostcardUploadJob;
  /** A durable job paused when a later read or checkpoint could not finish. */
  paused?: boolean;
  /** Fraction of the file's bytes that have landed, while the bytes stage runs. */
  progress?: number;
}

const KEY_PREFIX = 'media_upload_queue_v1:';
/** Finished jobs kept for the UI to report on; older ones are dropped. */
const KEEP_TERMINAL = 10;
/** A job that has paused this many times is failed rather than retried forever. */
export const MAX_RUNS = 25;

export function queueKey(accountId: string): string {
  return `${KEY_PREFIX}${accountId}`;
}

function isStoredJob(value: unknown, accountId: string): value is PostcardUploadJob {
  if (!value || typeof value !== 'object') return false;
  const job = value as Partial<PostcardUploadJob>;
  const stages = ['queued', 'shell', 'slot', 'bytes', 'poster', 'verified', 'done', 'failed', 'cancelled'];
  if (typeof job.id !== 'string' || !job.id || job.accountId !== accountId
    || !stages.includes(job.stage ?? '') || !Number.isFinite(job.createdAt) || !Number.isFinite(job.updatedAt)
    || !Number.isSafeInteger(job.runs) || job.runs! < 0) return false;
  const input = job.input;
  const asset = input?.asset;
  if (!input || !asset || typeof asset.uri !== 'string' || !asset.uri
    || typeof asset.mimeType !== 'string' || typeof asset.isVideo !== 'boolean'
    || !['public', 'private', 'trip_only'].includes(input.visibility) || typeof input.addToPassport !== 'boolean'
    || !input.location || typeof input.location !== 'object' || Array.isArray(input.location)) return false;
  if (['shell', 'slot', 'bytes', 'poster', 'verified', 'done'].includes(job.stage!) && !job.postId) return false;
  if (['slot', 'bytes', 'poster', 'verified', 'done'].includes(job.stage!) && !job.mediaId) return false;
  return true;
}

export class PostcardUploadQueue {
  private readonly rt: QueueRuntime;
  private readonly listeners = new Set<(e: QueueEvent) => void>();
  private readonly cancelled = new Set<string>();
  private draining: Promise<void> | null = null;
  private drainAgain = false;
  private active: { id: string; cancel?: () => void } | null = null;
  /** Serialises every read-modify-write of the stored list. */
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(rt: QueueRuntime) {
    this.rt = rt;
  }

  subscribe(listener: (e: QueueEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: QueueEvent): void {
    for (const l of this.listeners) {
      try { l(e); } catch { /* a listener must not break the runner */ }
    }
  }

  private async load(accountId: string): Promise<PostcardUploadJob[]> {
    // Only a missing key means empty. A read error, broken JSON, duplicate,
    // malformed or newer record is not an empty journal: it must leave the
    // entire stored queue untouched, so upsert never replaces recoverable
    // uploads after a transient storage failure.
    const raw = await this.rt.storage.getItem(queueKey(accountId));
    if (raw === null) return [];
    const unreadable = () => new Error(tr('memories.savedUploadsCouldNotReadTryAgain'));
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw unreadable(); }
    if (!Array.isArray(parsed)) throw unreadable();
    const seen = new Set<string>();
    for (const job of parsed) {
      if (!isStoredJob(job, accountId) || seen.has(job.id)) throw unreadable();
      seen.add(job.id);
    }
    return parsed;
  }

  private upsert(accountId: string, job: PostcardUploadJob, creating?: () => boolean): Promise<void> {
    const next = this.writeChain.then(async () => {
      const jobs = await this.load(accountId);
      if (creating && !creating()) throw new Error('Upload session changed'); // i18n-ignore: the composer says it in its own words
      const i = jobs.findIndex((j) => j.id === job.id);
      if (creating && i >= 0) throw new Error('Upload already exists'); // i18n-ignore: the composer says it in its own words
      if (!creating && i < 0) throw new Error('Upload no longer queued'); // i18n-ignore: ends the run of the queue, nobody reads it
      if (i >= 0) jobs[i] = { ...job, cancelRequested: job.cancelRequested || jobs[i].cancelRequested, ...(jobs[i].stage === 'cancelled' && job.stage === 'done' ? { stage: 'cancelled' as const, cleanupPending: true } : {}) }; else jobs.push(job);
      const live = jobs.filter((j) => (!TERMINAL_STAGES.has(j.stage) || j.cleanupPending || j.localDraftPending || j.localAssetPending || j.pendingOutcomes?.length));
      const done = jobs.filter((j) => TERMINAL_STAGES.has(j.stage) && !j.cleanupPending && !j.localDraftPending && !j.localAssetPending && !j.pendingOutcomes?.length).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, KEEP_TERMINAL);
      await this.rt.storage.setItem(queueKey(accountId), JSON.stringify([...live, ...done]));
    });
    this.writeChain = next.catch(() => {});
    return next;
  }

  /** The signed-in account's jobs, newest first. */
  async list(): Promise<PostcardUploadJob[]> {
    const owner = this.rt.captureAccount?.();
    if (this.rt.captureAccount && !owner) return [];
    const accountId = owner?.ownerId ?? await this.rt.accountId();
    if (!accountId) return [];
    const jobs = await this.load(accountId);
    if (owner ? !owner.isCurrent() : await this.rt.accountId() !== accountId) return [];
    return jobs.sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Record the job, then start (or join) the runner. Resolves once the job is
   * DURABLE — not when it finishes. Null when no account is signed in.
   */
  async enqueue(input: PostcardUploadInput, options: { start?: boolean; owner?: QueueOwner } = {}): Promise<PostcardUploadJob | null> {
    const owner = options.owner ?? this.rt.captureAccount?.();
    if (this.rt.captureAccount && !owner) return null;
    const accountId = await this.rt.accountId();
    const current = () => !owner || (owner.ownerId === accountId && owner.isCurrent());
    if (!accountId || !current()) return null;
    const job = newPostcardUploadJob(this.rt.newId(), accountId, input, this.rt.now());
    await this.upsert(accountId, job, current);
    if (await this.rt.accountId() !== accountId || !current()) {
      // The record is durable but its account or session changed: mark it
      // cancelled so it can never publish later under the original account.
      // A record that is no longer stored has nothing left to cancel.
      await this.upsert(accountId, { ...job, cancelRequested: true }).catch(() => {});
      return null;
    }
    this.emit({ job });
    if (options.start === false) return job;
    if (this.draining) this.drainAgain = true;
    // Explicit resume callers still receive a storage failure. The background
    // kickoff must not turn that same failure into an unhandled rejection; the
    // durable job is reported as paused to the account that queued it.
    void this.resumePending().catch(() => {
      if (owner?.isCurrent()) this.emit({ job, paused: true });
    });
    return job;
  }

  /** Stop the active transport immediately; cleanup persists at the next stage boundary. */
  async cancel(jobId: string): Promise<void> {
    this.cancelled.add(jobId);
    if (this.active?.id === jobId) this.active.cancel?.();
    const accountId = await this.rt.accountId();
    if (!accountId) return;
    const work = this.writeChain.then(async () => {
      if (await this.rt.accountId() !== accountId) return;
      const jobs = await this.load(accountId), index = jobs.findIndex(j => j.id === jobId);
      if (index < 0) return;
      jobs[index] = { ...jobs[index], cancelRequested: true,
        ...(jobs[index].stage === 'done' ? { cleanupPending: true } : {}) };
      await this.rt.storage.setItem(queueKey(accountId), JSON.stringify(jobs));
    });
    this.writeChain = work.catch(() => {}); await work;
    if (this.draining) this.drainAgain = true;
    void this.resumePending().catch(() => {});
  }

  /**
   * Run every unfinished job of the signed-in account, oldest first, one at a
   * time. Concurrent callers share one run. Resolves when the run ends.
   */
  resumePending(): Promise<void> {
    if (!this.draining) {
      this.draining = this.drain().finally(() => {
        this.draining = null;
        if (this.drainAgain) { this.drainAgain = false; return this.resumePending(); }
      });
    }
    return this.draining;
  }

  private async drain(): Promise<void> {
    const accountId = await this.rt.accountId();
    if (!accountId) return;
    const pending = (await this.load(accountId))
      .filter((j) => (!TERMINAL_STAGES.has(j.stage) || j.cleanupPending || j.localDraftPending || j.localAssetPending || j.pendingOutcomes?.length))
      .sort((a, b) => a.createdAt - b.createdAt);
    if (pending.length === 0) return;
    for (const stored of pending) {
      // The account may have changed while an earlier job ran.
      if ((await this.rt.accountId()) !== accountId) return;
      let deps: Omit<PipelineDeps, 'persist'>;
      try { deps = await this.rt.deps(accountId, stored.id); } catch { return; }
      if (deps.isCurrent?.() === false) { deps.dispose?.(); return; }
      this.active = { id: stored.id, cancel: deps.cancel };
      try {
      let job = stored;
      if (job.runs >= MAX_RUNS && !TERMINAL_STAGES.has(job.stage) && job.stage !== 'verified' && !job.cleanupPending && !job.cancelRequested) {
        // Where /complete itself publishes (no separate publish step), a job
        // exhausted at the poster checkpoint may already be posted: keep it.
        const uncertain = job.stage === 'poster' && !deps.publish;
        let cleanupPending = !!job.postId && !uncertain;
        if (cleanupPending) { try { await deps.discardShell(job.postId!); cleanupPending = false; } catch { /* retry cleanup next foreground */ } }
        job = { ...job, lastErrorIn: appLocale(), cleanupPending, localAssetPending: !!job.input.retainedDraftAssetUri, stage: 'failed', retryable: false, updatedAt: this.rt.now(),
          ...(uncertain ? { completionUncertain: true, lastError: tr('memories.confirmationTimedOutCheckPostcardsBefore') } : { lastError: tr('memories.uploadGaveUpAfterRepeatedFailures') }),
          pendingOutcomes: job.input.trackOutcomes ? [...(job.pendingOutcomes ?? []), { event_id: newClientEventId(), version: 1 as const, surface: 'postcard' as const, outcome: 'upload_failed' as const, failure_code: 'unknown' as const }].slice(-50) : job.pendingOutcomes };
        await this.upsert(accountId, job);
        if (deps.isCurrent?.() !== false) this.emit({ job });
      }
      let latest = job;
      job = await runPostcardUpload(
        job,
        {
          ...deps,
          persist: (j) => this.upsert(accountId, j),
        },
        {
          onStage: (j) => {
            latest = j;
            if (deps.isCurrent?.() !== false) this.emit({ job: j });
          },
          onProgress: (progress) => { if (deps.isCurrent?.() !== false) this.emit({ job: latest, progress }); },
          isCancelled: () => this.cancelled.has(stored.id),
        },
      );
      if (deps.recordOutcome && job.pendingOutcomes?.length) {
        const remaining = [];
        for (const event of job.pendingOutcomes) { if (!await deps.recordOutcome(event)) remaining.push(event); }
        await this.upsert(accountId, { ...job, pendingOutcomes: remaining });
      }
      this.cancelled.delete(stored.id);
      // A paused job stays paused for this run; the next trigger resumes it.
      } catch (error) {
        if (deps.isCurrent?.() !== false && await this.rt.accountId() === accountId) {
          this.emit({ job: { ...stored, retryable: true, lastErrorIn: appLocale(),
            lastError: tr('memories.uploadPausedCheckConnectionStorage') } });
        }
        throw error;
      } finally { this.active = null; deps.dispose?.(); }
    }
  }
}

// ── The device queue (lazily assembled; transport policy stays in the runtime) ──

let _queue: PostcardUploadQueue | null = null;

/** Test seam: replace the device queue (or clear it with null). */
export function _setPostcardUploadQueue(queue: PostcardUploadQueue | null): void {
  _queue = queue;
}

export async function getPostcardUploadQueue(): Promise<PostcardUploadQueue> {
  if (_queue) return _queue;
  const { deviceQueueRuntime } = await import('./postcardUploadDevice.ts');
  _queue ??= new PostcardUploadQueue(deviceQueueRuntime());
  return _queue;
}

/**
 * census-media §37.8 — the slots of every upload that can still RESUME on this
 * device, under ANY account: a job is stored under the account that made it and
 * waits there while another account is signed in, so the sweep must not read
 * one account's list as the whole truth. The key (slotOwnerKey) is the one the
 * transport writes into each staged copy's name.
 *
 * Null — "unknown", so the sweep deletes nothing with an owner — when the store
 * cannot enumerate its keys, a read fails, or a queue entry does not parse. A
 * job that has not reserved its slot yet (no mediaId) cannot have staged a byte.
 */
export async function liveUploadOwners(storage: QueueStorage): Promise<Set<string> | null> {
  if (typeof storage.allKeys !== 'function') return null;
  try {
    const owners = new Set<string>();
    for (const key of await storage.allKeys()) {
      if (!key.startsWith(KEY_PREFIX)) continue;
      const raw = await storage.getItem(key);
      if (raw === null) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return null;
      for (const job of parsed as Array<Partial<PostcardUploadJob> | null>) {
        if (!job || typeof job.stage !== 'string') return null;
        if (TERMINAL_STAGES.has(job.stage)) continue;
        if (typeof job.postId === 'string' && typeof job.mediaId === 'string') owners.add(slotOwnerKey(job.postId, job.mediaId));
      }
    }
    return owners;
  } catch {
    return null;
  }
}
import { slotOwnerKey } from './resumableUpload.ts'; import { appLocale, tr } from '../../i18n/index.ts';

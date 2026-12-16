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
 * Gated by uploadTransportFlag (ships OFF). Every effect is injected through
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
    // Only a missing key means empty. A read error, broken JSON, duplicate
    // or newer record must leave the entire stored queue untouched.
    const raw = await this.rt.storage.getItem(queueKey(accountId));
    if (raw === null) return [];
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new Error('Upload queue is unreadable'); }
    if (!Array.isArray(parsed)) throw new Error('Upload queue is unreadable');
    const seen = new Set<string>();
    for (const job of parsed) {
      if (!job || job.accountId !== accountId || typeof job.id !== 'string' || !job.id || seen.has(job.id) ||
          !Number.isSafeInteger(job.runs) || job.runs < 0 || !Number.isFinite(job.createdAt) || !Number.isFinite(job.updatedAt) ||
          !['queued', 'shell', 'slot', 'bytes', 'poster', 'done', 'failed', 'cancelled'].includes(job.stage) ||
          typeof job.input?.asset?.uri !== 'string' || !job.input.asset.uri ||
          !['public', 'private', 'trip_only'].includes(job.input.visibility) ||
          typeof job.input.addToPassport !== 'boolean') {
        throw new Error('Upload queue is unreadable');
      }
      seen.add(job.id);
    }
    return parsed;
  }

  private upsert(accountId: string, job: PostcardUploadJob, creating?: () => boolean): Promise<void> {
    const next = this.writeChain.then(async () => {
      const jobs = await this.load(accountId);
      if (creating && !creating()) throw new Error('Upload session changed');
      const i = jobs.findIndex((j) => j.id === job.id);
      if (creating && i >= 0) throw new Error('Upload already exists');
      if (!creating && i < 0) throw new Error('Upload no longer queued');
      if (i >= 0) jobs[i] = job; else jobs.push(job);
      const live = jobs.filter((j) => !TERMINAL_STAGES.has(j.stage));
      const done = jobs.filter((j) => TERMINAL_STAGES.has(j.stage)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, KEEP_TERMINAL);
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
  async enqueue(input: PostcardUploadInput, source?: QueueOwner): Promise<PostcardUploadJob | null> {
    const owner = source ?? this.rt.captureAccount?.();
    if (this.rt.captureAccount && !owner) return null;
    const accountId = await this.rt.accountId();
    const current = () => !owner || (owner.ownerId === accountId && owner.isCurrent());
    if (!accountId || !current()) return null;
    const job = newPostcardUploadJob(this.rt.newId(), accountId, input, this.rt.now());
    await this.upsert(accountId, job, current);
    if (await this.rt.accountId() !== accountId || !current()) return null;
    this.emit({ job });
    if (this.draining) this.drainAgain = true;
    void this.resumePending().catch(() => {
      if (owner?.isCurrent()) this.emit({ job, paused: true });
    });
    return job;
  }

  /** Stop the active transport immediately; cleanup persists at the next stage boundary. */
  cancel(jobId: string): void {
    this.cancelled.add(jobId);
    if (this.active?.id === jobId) this.active.cancel?.();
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
      .filter((j) => !TERMINAL_STAGES.has(j.stage))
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
      if (job.runs >= MAX_RUNS) {
        if (job.postId && job.stage !== 'poster') await deps.discardShell(job.postId).catch(() => {});
        job = { ...job, stage: 'failed', retryable: false, completionUncertain: job.stage === 'poster', lastError: job.stage === 'poster' ? 'Confirmation timed out. Check your postcards before posting again.' : 'Upload gave up after repeated failures', updatedAt: this.rt.now() };
        await this.upsert(accountId, job);
        if (deps.isCurrent?.() !== false) this.emit({ job });
        continue;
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
      this.cancelled.delete(stored.id);
      // A paused job stays paused for this run; the next trigger resumes it.
      } finally { this.active = null; deps.dispose?.(); }
    }
  }
}

// ── The device queue (lazily assembled; nothing here runs while the flag is off) ──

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
import { slotOwnerKey } from './resumableUpload.ts';

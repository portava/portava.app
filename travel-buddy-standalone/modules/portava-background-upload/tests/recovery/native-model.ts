/**
 * A NODE MODEL of the Android native half — NOT native execution.
 *
 * Mirrors, function by function, android/src/main/java/com/portava/media/upload/:
 *   UploadPolicy / UploadEngine   (UploadEngine.kt)
 *   UploadRuntime / UploadService (UploadService.kt)
 *   PortavaBackgroundUploadModule (PortavaBackgroundUploadModule.kt)
 * so the REAL JavaScript bridge adapter (androidBackgroundUpload.ts) and the
 * real queue run against the same contract the Kotlin code states. It cannot
 * certify the Kotlin, Expo Modules, the Android service lifecycle or OEM
 * scheduling; the emulator rerun in README.md is what does.
 *
 * The one test-only difference from production: the fixture CA is injected
 * into the HTTPS agent, as UploadServiceTest.kt injects HandshakeCertificates.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, createReadStream } from 'node:fs';
import https from 'node:https';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_TASKS = 32;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_QUEUED_BYTES = 256 * 1024 * 1024;
const WORKERS = 3;

const effectivePort = (u: URL) => Number(u.port || (u.protocol === 'https:' ? 443 : 80));
const require_ = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };

/** UploadPolicy (UploadEngine.kt:20-45). */
export const UploadPolicy = {
  origin(raw: string): URL {
    const url = new URL(raw);
    require_(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && url.pathname === '/', 'Invalid upload origin');
    return url;
  },
  destination(raw: string, origin: URL): URL {
    const url = new URL(raw);
    require_(url.protocol === 'https:' && url.hostname === origin.hostname && effectivePort(url) === effectivePort(origin)
      && !url.username && !url.password && !url.hash
      && url.pathname.startsWith('/storage/v1/object/upload/sign/')
      && !!url.searchParams.get('token')?.trim(), 'Untrusted upload destination');
    return url;
  },
  file(raw: string, roots: string[]): string {
    const uri = new URL(raw);
    require_(uri.protocol === 'file:' && !uri.host && !uri.search && !uri.hash, 'Invalid upload file');
    let file: string;
    try { file = realpathSync(fileURLToPath(uri)); } catch { throw new Error('Invalid upload file size'); }
    require_(roots.some((r) => file.startsWith(realpathSync(r) + sep)), 'Upload file is outside app storage');
    const st = statSync(file);
    require_(st.isFile() && st.size >= 1 && st.size <= MAX_FILE_BYTES, 'Invalid upload file size');
    return file;
  },
};

export type UploadResult = { status: number; retryAfter: string | null };
type Progress = { id: string; sent: number; total: number };
type Task = {
  id: string; owner: string; file: string; size: number; url: URL; mime: string;
  progress: (p: Progress) => void; completion: (r: { ok: true; value: UploadResult } | { ok: false; error: Error }) => void;
  started: boolean; cancelled: boolean; request?: import('node:http').ClientRequest; sent: number;
};

/** UploadEngine (UploadEngine.kt:49-178). One instance per process (UploadRuntime.engine). */
export class UploadEngine {
  private owner: string | null = null;
  private origin: URL | null = null;
  private readonly tasks = new Map<string, Task>();
  private running = 0;
  private readonly waiting: Task[] = [];
  changed: (() => void) | null = null;
  /** Lab instrumentation only. */
  readonly stats = { maxConcurrent: 0, started: 0, bytesSent: 0 };
  constructor(private readonly roots: string[], private readonly agent: https.Agent) {}

  bind(key: string, rawOrigin: string): void {
    require_(key.length >= 1 && key.length <= 200, 'Invalid upload owner');
    const destination = UploadPolicy.origin(rawOrigin);
    if (this.owner === key && this.origin?.href === destination.href) return;
    this.cancelAllLocked();
    this.owner = key; this.origin = destination;
    this.changed?.();
  }
  ownerKey(): string | null { return this.owner; }
  clear(key: string): void {
    if (this.owner !== key) return;
    this.owner = null; this.origin = null;
    this.cancelAllLocked();
    this.changed?.();
  }
  enqueue(id: string, key: string, url: string, uri: string, mime: string, progress: Task['progress'], completion: Task['completion']): void {
    require_(/^[A-Za-z0-9_-]{1,100}$/.test(id), 'Invalid upload id');
    require_(mime.length <= 100 && /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/.test(mime), 'Invalid media type');
    const file = UploadPolicy.file(uri, this.roots);
    const size = statSync(file).size;
    require_(this.owner === key && this.origin !== null, 'Upload session changed');
    const queued = [...this.tasks.values()].reduce((a, t) => a + t.size, 0);
    require_(!this.tasks.has(id) && this.tasks.size < MAX_TASKS && queued + size <= MAX_QUEUED_BYTES, 'Upload queue capacity exceeded');
    this.tasks.set(id, { id, owner: key, file, size, url: UploadPolicy.destination(url, this.origin!), mime, progress, completion, started: false, cancelled: false, sent: 0 });
  }
  /** Only called after the service is visibly in the foreground. */
  start(): void {
    for (const task of this.tasks.values()) {
      if (task.started) continue;
      task.started = true;
      if (this.waiting.length + this.running >= WORKERS + MAX_TASKS) throw new Error('RejectedExecutionException');
      this.waiting.push(task);
    }
    this.pump();
    this.changed?.();
  }
  cancel(id: string, key: string): void {
    const task = this.tasks.get(id);
    if (task && task.owner === key) this.removeCancelled(task);
    this.changed?.();
  }
  cancelAll(): void { this.cancelAllLocked(); this.changed?.(); }
  private cancelAllLocked(): void { for (const t of [...this.tasks.values()]) this.removeCancelled(t); }
  private removeCancelled(task: Task): void {
    this.tasks.delete(task.id);
    task.cancelled = true;
    task.request?.destroy();
    const i = this.waiting.indexOf(task); if (i >= 0) this.waiting.splice(i, 1); // workers.purge()
    task.completion({ ok: false, error: new Error('Upload cancelled') });
  }
  snapshot(): [number, number] {
    const all = [...this.tasks.values()];
    const total = all.reduce((a, t) => a + t.size, 0);
    return [all.length, total === 0 ? 0 : Math.floor((100 * all.reduce((a, t) => a + t.sent, 0)) / total)];
  }
  /** Lab instrumentation only. */
  inspect() { return { owner: this.owner, tasks: this.tasks.size, running: this.running, waiting: this.waiting.length, ...this.stats }; }

  private pump(): void {
    while (this.running < WORKERS && this.waiting.length > 0) {
      const task = this.waiting.shift()!;
      this.running++;
      this.stats.maxConcurrent = Math.max(this.stats.maxConcurrent, this.running);
      void this.run(task).finally(() => { this.running--; this.pump(); });
    }
  }
  private current(task: Task) { return this.tasks.get(task.id) === task && this.owner === task.owner; }
  private async run(task: Task): Promise<void> {
    let result: { ok: true; value: UploadResult } | { ok: false; error: Error };
    try {
      if (!this.current(task)) throw new Error('Upload cancelled');
      if (statSync(task.file).size !== task.size) throw new Error('Upload file changed');
      this.stats.started++;
      const value = await new Promise<UploadResult>((resolve, reject) => {
        const req = https.request(task.url, {
          method: 'PUT', agent: this.agent, timeout: 30_000,
          headers: { 'content-type': task.mime, 'content-length': String(task.size), 'x-upsert': 'true' },
        }, (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0, retryAfter: (res.headers['retry-after'] as string | undefined) ?? null }));
          res.on('error', reject);
        });
        const callTimer = setTimeout(() => req.destroy(new Error('call timeout')), 15 * 60_000);
        req.on('close', () => clearTimeout(callTimer));
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
        task.request = req;
        // RequestBody.writeTo: 64 KiB reads, cancellation checked before each, progress at most every 250 ms.
        const input = createReadStream(task.file, { highWaterMark: 64 * 1024 });
        let sent = 0; let lastReport = 0n;
        input.on('data', (chunk) => {
          if (!this.current(task)) { input.destroy(); req.destroy(new Error('Upload cancelled')); return; }
          const buf = chunk as Buffer;
          sent += buf.length; this.stats.bytesSent += buf.length;
          if (!req.write(buf)) { input.pause(); req.once('drain', () => input.resume()); }
          const now = process.hrtime.bigint();
          if (sent === task.size || now - lastReport > 250_000_000n) {
            lastReport = now;
            if (this.tasks.get(task.id) === task) { task.sent = sent; task.progress({ id: task.id, sent, total: task.size }); }
            this.changed?.();
          }
        });
        input.on('end', () => { if (sent !== task.size) req.destroy(new Error('Upload file ended early')); else req.end(); });
        input.on('error', (e) => req.destroy(e));
      });
      result = { ok: true, value };
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e : new Error(String(e)) };
    }
    if (this.tasks.get(task.id) === task) {
      this.tasks.delete(task.id);
      // Do not forward exception messages: an HTTP exception can contain a signed URL.
      task.completion(result.ok ? result : { ok: false, error: new Error('Upload interrupted') });
    }
    this.changed?.();
  }
}

/** UploadRuntime (UploadService.kt:16-29): process-wide, survives a JS reload, dies with the process. */
export class UploadRuntime {
  running = false;
  onUserCancel: (() => void) | null = null;
  private instance: UploadEngine | null = null;
  constructor(private readonly appDir: string, private readonly agent: https.Agent) {}
  private prefsFile() { return join(this.appDir, 'shared_prefs', 'portava_upload_cancellations.json'); }
  private readPrefs(): Record<string, number> { const f = this.prefsFile(); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; }
  wasCancelled(key: string): boolean { return Object.prototype.hasOwnProperty.call(this.readPrefs(), key); }
  rememberCancellation(key: string): void {
    const prefs = this.readPrefs();
    const entries = Object.entries(prefs).sort((a, b) => b[1] - a[1]).slice(0, 99);
    const next = Object.fromEntries(entries); next[key] = Date.now();
    const f = this.prefsFile(); mkdirSync(dirname(f), { recursive: true });
    const tmp = `${f}.tmp`; writeFileSync(tmp, JSON.stringify(next)); const fd = openSync(tmp, 'r'); fsyncSync(fd); closeSync(fd); renameSync(tmp, f); // commit()
  }
  engine(): UploadEngine {
    return this.instance ??= new UploadEngine([join(this.appDir, 'cache'), join(this.appDir, 'files')], this.agent);
  }
}

export type NotificationState = { visible: boolean; count: number; progress: number; text: string; posts: number };

/** UploadService (UploadService.kt:31-88). */
export class UploadServiceModel {
  private created = false;
  private timer: NodeJS.Timeout | null = null;
  readonly notification: NotificationState = { visible: false, count: 0, progress: 0, text: '', posts: 0 };
  /** Proposed-repair arm only: Cancel intents carry the owner they were shown for. */
  ownerBoundCancel = false;
  private shownOwner: string | null = null;
  constructor(private readonly rt: UploadRuntime, private readonly onChange: (n: NotificationState) => void) {}
  private get engine() { return this.rt.engine(); }
  private notify() {
    const [count, progress] = this.engine.snapshot();
    Object.assign(this.notification, { visible: true, count, progress, text: count === 1 ? '1 transfer in progress' : `${count} transfers in progress`, posts: this.notification.posts + 1 });
    this.shownOwner = this.engine.ownerKey();
    this.onChange(this.notification);
  }
  private readonly update = () => {
    this.timer = null;
    const [count] = this.engine.snapshot();
    if (count === 0) this.stopSelf(); else this.notify();
  };
  private onCreate() {
    this.created = true;
    this.rt.running = true;
    this.engine.changed = () => { if (this.timer) clearTimeout(this.timer); this.timer = setTimeout(this.update, 200); };
  }
  /** context.startForegroundService(Intent(..., UploadService)) / a PendingIntent to it. */
  startCommand(action: 'start' | 'cancel', intentOwner?: string | null): void {
    if (!this.created) this.onCreate();
    this.notify(); // startForeground(ID, notification(), DATA_SYNC)
    if (action === 'cancel') {
      const owner = this.engine.ownerKey();
      // Proposed repair (UploadService.kt): a Cancel built for an earlier owner is recorded for THAT owner only.
      if (this.ownerBoundCancel && intentOwner != null && intentOwner !== owner) {
        this.rt.rememberCancellation(intentOwner);
        if (this.engine.snapshot()[0] === 0) this.stopSelf(); else this.onChange(this.notification);
        return;
      }
      if (owner) this.rt.rememberCancellation(owner);
      this.rt.onUserCancel?.();
      this.engine.cancelAll();
      this.stopSelf();
    } else this.engine.start();
  }
  /** The owner the visible notification's Cancel action was built for (proposed repair puts it in the intent). */
  cancelIntentOwner(): string | null { return this.shownOwner; }
  private stopSelf() { if (this.created) setImmediate(() => this.onDestroy()); }
  private onDestroy() {
    if (!this.created) return;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    this.engine.changed = null;
    this.engine.cancelAll();
    this.rt.running = false; this.created = false;
    Object.assign(this.notification, { visible: false, count: 0, progress: 0, text: '' });
    this.onChange(this.notification);
  }
}

type Emit = (event: 'onUploadProgress' | 'onUploadCancelled', payload: unknown) => void;
/** PortavaBackgroundUploadModule (PortavaBackgroundUploadModule.kt): one instance per JS runtime. */
export class ModuleInstance {
  foreground = true;
  boundOwner: string | null = null;
  private boundEngine: UploadEngine | null = null;
  constructor(private readonly rt: UploadRuntime, private readonly service: UploadServiceModel, private readonly emit: Emit) {
    // OnCreate
    this.rt.onUserCancel = () => { if (this.boundOwner) this.emit('onUploadCancelled', { owner: this.boundOwner }); };
  }
  async bindAsync(owner: string, origin: string) { const engine = this.rt.engine(); engine.bind(owner, origin); this.boundEngine = engine; this.boundOwner = owner; }
  async wasCancelledAsync(owner: string) { return this.rt.wasCancelled(owner); }
  async cancelOwnerAsync(owner: string) { this.rt.rememberCancellation(owner); this.rt.engine().clear(owner); }
  async clearAsync(owner: string) { this.rt.engine().clear(owner); if (this.boundOwner === owner) this.boundOwner = null; }
  async cancelAsync(id: string, owner: string) { this.rt.engine().cancel(id, owner); }
  uploadAsync(id: string, owner: string, url: string, uri: string, mime: string): Promise<{ status: number; headers: Record<string, string | null> }> {
    return new Promise((resolve, reject) => {
      const engine = this.rt.engine();
      if (!this.foreground && !this.rt.running) {
        reject(Object.assign(new Error('Open the app to resume this upload'), { code: 'ERR_UPLOAD_FOREGROUND_REQUIRED' }));
        return;
      }
      let enqueued = false;
      try {
        engine.enqueue(id, owner, url, uri, mime,
          (p) => this.emit('onUploadProgress', { id: p.id, totalBytesSent: p.sent, totalBytesExpectedToSend: p.total }),
          (r) => r.ok ? resolve({ status: r.value.status, headers: { 'retry-after': r.value.retryAfter } })
            : reject(Object.assign(new Error('Upload interrupted or cancelled'), { code: 'ERR_UPLOAD_INTERRUPTED' })));
        enqueued = true;
        this.service.startCommand('start');
      } catch {
        engine.cancel(id, owner);
        if (!enqueued) reject(Object.assign(new Error('Upload could not start'), { code: 'ERR_UPLOAD_START' }));
      }
    });
  }
  onActivityEntersBackground() { this.foreground = false; }
  onActivityEntersForeground() { this.foreground = true; }
  /** OnDestroy */
  destroy() {
    if (this.boundOwner) this.boundEngine?.clear(this.boundOwner);
    this.boundOwner = null; this.boundEngine = null;
    this.rt.onUserCancel = null;
  }
}

/**
 * Orchestration helpers: the fixture server, disposable app processes, kills
 * with PID proof, barriers, and evidence capture. Only processes this file
 * spawned are ever signalled.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

export const HERE = new URL('.', import.meta.url).pathname;
export const MOBILE = resolve(HERE, '../../../..');
export const API = resolve(MOBILE, '../artifacts/api-server');

export type Lab = { root: string; fixture: string; manifest: any; ca: string; tls: string; env: NodeJS.ProcessEnv };
export function openLab(root: string): Lab {
  const manifest = JSON.parse(readFileSync(join(root, 'fixtures/manifest.json'), 'utf8'));
  const pass = readFileSync(join(root, 'pg/local-pass'), 'utf8').trim();
  const port = readFileSync(join(root, 'pg/port'), 'utf8').trim();
  return {
    root, manifest, fixture: join(root, 'fixtures/postcard-fixture.jpg'), ca: join(root, 'tls/ca.crt'), tls: join(root, 'tls'),
    env: {
      ...process.env, LC_ALL: 'en_US.UTF-8', TZ: 'UTC', TMPDIR: join(root, 'tmp'), PRESSED_LAYOVER_CACHE: join(root, 'tmp/pressed-cache'),
      SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: 'dummy', EVENT_MENU_RANKING_MODE: 'shadow',
      LOCAL_DB_URL: `postgresql://postgres:${pass}@127.0.0.1:${port}/postgres`,
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } }

export class Fixture {
  control = ''; pid = 0; state: any; private child!: ChildProcess;
  constructor(readonly lab: Lab, readonly dir: string) {}
  async start() {
    mkdirSync(this.dir, { recursive: true });
    const log = join(this.dir, 'fixture-server.log');
    this.child = spawn(process.execPath, ['--import', 'tsx/esm', 'scripts/upload-recovery-fixture.ts', '--state-dir', this.dir, '--tls-dir', this.lab.tls], { cwd: API, env: this.lab.env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child.stdout!.on('data', (c) => appendFileSync(log, c)); this.child.stderr!.on('data', (c) => appendFileSync(log, c));
    for (let i = 0; i < 240 && !existsSync(join(this.dir, 'fixture-ready.json')); i++) { if (this.child.exitCode !== null) break; await sleep(250); }
    if (!existsSync(join(this.dir, 'fixture-ready.json'))) throw new Error(`fixture server did not start; see ${log}`);
    const ready = JSON.parse(readFileSync(join(this.dir, 'fixture-ready.json'), 'utf8'));
    this.control = ready.control; this.pid = ready.pid;
    this.state = await this.get('/state');
    return this;
  }
  async get(path: string) { const r = await fetch(this.control + path); return r.json() as Promise<any>; }
  async post(path: string, body: unknown = {}) { const r = await fetch(this.control + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json() as Promise<any>; }
  arm(b: { id: string; kind: string; index?: number; bytes?: number; user?: string; expireTokens?: boolean; drop?: boolean }) { return this.post('/arm', b); }
  async wait(id: string, timeoutMs = 60_000) { const r = await this.get(`/wait?id=${encodeURIComponent(id)}&timeoutMs=${timeoutMs}`); if (!r.reached) throw new Error(`barrier ${id} not reached in ${timeoutMs} ms`); return r; }
  release(id: string) { return this.post('/release', { id }); }
  mark(name: string, extra: Record<string, unknown> = {}) { return this.post('/mark', { name, ...extra }); }
  snapshot() { return this.get('/snapshot'); }
  async stop() { if (this.child.exitCode === null) { await this.post('/shutdown').catch(() => {}); for (let i = 0; i < 40 && this.child.exitCode === null; i++) await sleep(100); if (this.child.exitCode === null) this.child.kill('SIGKILL'); } }
}

export type Asset = { uri: string; fileName: string; mimeType: string; isVideo: boolean; fileSizeBytes: number; width: number; height: number; durationSeconds: null };
/** A fresh app data directory: the picker's cache copy of the fixture (expo-image-picker copies into cache/ImagePicker). */
export function makeAppDir(lab: Lab, dir: string): { appDir: string; asset: Asset } {
  const appDir = join(dir, 'app-data');
  for (const d of ['cache/ImagePicker', 'files', 'shared_prefs', 'databases', 'secure-store']) mkdirSync(join(appDir, d), { recursive: true });
  const name = 'B8F3C1D2-0E4A-4F6B-9C7D-1A2B3C4D5E6F.jpg';
  copyFileSync(lab.fixture, join(appDir, 'cache/ImagePicker', name));
  return { appDir, asset: { uri: `file://${join(appDir, 'cache/ImagePicker', name)}`, fileName: name, mimeType: 'image/jpeg', isVideo: false, fileSizeBytes: lab.manifest.size, width: lab.manifest.width, height: lab.manifest.height, durationSeconds: null } };
}
export function seedSession(appDir: string, s: { userId: string; sessionId: string; token: string } | null) {
  const f = join(appDir, 'secure-store/session.json');
  if (s) writeFileSync(f, JSON.stringify(s)); else rmSync(f, { force: true });
}

export class App {
  pid = 0; events: any[] = []; exited = false; private child!: ChildProcess; private seq = 0; private waiters: Array<{ pred: (e: any) => boolean; resolve: (e: any) => void }> = [];
  constructor(readonly lab: Lab, readonly fixture: Fixture, readonly appDir: string, readonly label: string, readonly logDir: string) {}
  start(opts: { flag?: boolean | null; preDispatchBarrier?: string; ownerBoundCancel?: boolean; fault?: string } = {}) {
    const cfg = { appDir: this.appDir, ca: this.lab.ca, flag: opts.flag === undefined ? true : opts.flag, preDispatchBarrier: opts.preDispatchBarrier, ownerBoundCancel: opts.ownerBoundCancel, fault: opts.fault };
    this.child = spawn(process.execPath, ['--import', 'tsx/esm', join(HERE, 'app-process.ts'), JSON.stringify(cfg)], {
      cwd: MOBILE, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_EXTRA_CA_CERTS: this.lab.ca, EXPO_PUBLIC_API_BASE_URL: `${this.fixture.state.apiOrigin}/`, EXPO_PUBLIC_SUPABASE_URL: this.fixture.state.storageOrigin, TMPDIR: join(this.lab.root, 'tmp') },
    });
    this.pid = this.child.pid!;
    const log = join(this.logDir, `app-${this.label}.jsonl`);
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      appendFileSync(log, line + '\n');
      let e: any; try { e = JSON.parse(line); } catch { return; }
      this.events.push(e);
      for (const w of [...this.waiters]) if (w.pred(e)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(e); }
    });
    this.child.stderr!.on('data', (c) => appendFileSync(join(this.logDir, `app-${this.label}.stderr.log`), c));
    this.child.on('exit', () => { this.exited = true; });
    return this;
  }
  waitFor(pred: (e: any) => boolean, timeoutMs = 90_000, what = 'event'): Promise<any> {
    const hit = this.events.find(pred); if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve: (e: any) => { clearTimeout(t); resolve(e); } };
      const t = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error(`${this.label}: timed out waiting for ${what}`)); }, timeoutMs);
      this.waiters.push(w);
    });
  }
  /** Wait for a NEW event after the call. */
  next(pred: (e: any) => boolean, timeoutMs = 90_000, what = 'event') { const from = this.events.length; return this.waitFor((e) => this.events.indexOf(e) >= from && pred(e), timeoutMs, what); }
  async send(cmd: string, args: unknown = {}, timeoutMs = 60_000): Promise<any> {
    const id = ++this.seq; const from = this.events.length;
    this.child.stdin!.write(JSON.stringify({ id, cmd, args }) + '\n');
    const r = await this.waitFor((e) => this.events.indexOf(e) >= from && e.ev === 'reply' && e.id === id, timeoutMs, `reply to ${cmd}`);
    return r.result;
  }
  ready() { return this.waitFor((e) => e.ev === 'ready', 60_000, 'JS runtime ready'); }
  /** SIGKILL (process death / force-stop share this at the JS level). Returns PID proof. */
  async kill(kind: 'process-death' | 'force-stop') {
    const pid = this.pid; const before = alive(pid);
    this.child.kill('SIGKILL');
    for (let i = 0; i < 100 && (alive(pid) || !this.exited); i++) await sleep(20);
    const proof = { kind, pid, aliveBefore: before, aliveAfter: alive(pid), exitObserved: this.exited, signal: 'SIGKILL', at: Date.now() };
    if (kind === 'force-stop') {
      // Android force-stop additionally removes the app's notifications and leaves it in the stopped state.
      // The native model's notification lives only in this process, so both are already gone here.
      Object.assign(proof, { note: 'force-stop: same SIGKILL at this layer; OS stopped-state is not modelled' });
    }
    if (proof.aliveAfter) throw new Error(`pid ${pid} still alive after SIGKILL`);
    return proof;
  }
  async quit() { if (!this.exited) { this.child.kill('SIGKILL'); for (let i = 0; i < 100 && !this.exited; i++) await sleep(20); } }
}

/** Read a queue straight from the AsyncStorage file the app persisted. */
export function storedQueue(appDir: string, userId: string): { raw: string | null; jobs: any[] | null } {
  const f = join(appDir, 'databases/RKStorage', encodeURIComponent(`media_upload_queue_v1:${userId}`));
  if (!existsSync(f)) return { raw: null, jobs: null };
  const raw = readFileSync(f, 'utf8');
  try { return { raw, jobs: JSON.parse(raw) }; } catch { return { raw, jobs: null }; }
}
export function stagedFiles(appDir: string) {
  const d = join(appDir, 'cache');
  return readdirSync(d).filter((n) => n.startsWith('media-upload-part')).map((name) => ({ name, size: statSync(join(d, name)).size }));
}
export { sleep };

/**
 * One disposable "app process": the native model on the main thread (process-
 * wide UploadRuntime, the service, the notification) and the JS runtime in a
 * worker. SIGKILL of this process is process death; terminating only the
 * worker is a JS reload. Commands arrive as JSON lines on stdin; events leave
 * as JSON lines on stdout. Writes nothing outside --app-dir.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';
import { ModuleInstance, UploadRuntime, UploadServiceModel } from './native-model.ts';

const cfg = JSON.parse(process.argv[2] ?? '{}') as { appDir: string; ca: string; flag?: boolean | null; preDispatchBarrier?: string; ownerBoundCancel?: boolean; fault?: string };
const out = (event: Record<string, unknown>) => process.stdout.write(JSON.stringify({ t: Date.now(), pid: process.pid, ...event }) + '\n');
writeFileSync(join(cfg.appDir, 'app.pid'), String(process.pid));

const agent = new https.Agent({ ca: readFileSync(cfg.ca), keepAlive: true, maxSockets: 6 });
const runtime = new UploadRuntime(cfg.appDir, agent);
const service = new UploadServiceModel(runtime, (n) => out({ ev: 'notification', ...n }));
service.ownerBoundCancel = cfg.ownerBoundCancel === true;
// Negative control only: an engine that ignores account replacement (proves the checker sees cross-owner work).
if (cfg.fault === 'bind-keeps-previous-owner-work') {
  const engine = runtime.engine() as any;
  const original = engine.bind.bind(engine);
  engine.bind = (key: string, origin: string) => { const tasks = engine.tasks; engine.tasks = new Map(); original(key, origin); for (const [k, v] of tasks) { v.owner = key; engine.tasks.set(k, v); } };
}

let worker: Worker | null = null; let mod: ModuleInstance | null = null; let runtimeSeq = 0;
let commandSeq = 0; const pendingCommands = new Map<number, (v: unknown) => void>();

function startJs(extra: Record<string, unknown> = {}) {
  const runtimeId = ++runtimeSeq;
  const w = new Worker(new URL('./js-bootstrap.mjs', import.meta.url), { workerData: { appDir: cfg.appDir, runtimeId, flag: cfg.flag ?? null, ...extra } });
  // Expo creates the module for this runtime (OnCreate).
  const m = new ModuleInstance(runtime, service, (name, payload) => { if (worker === w) w.postMessage({ type: 'event', name, payload }); });
  worker = w; mod = m;
  w.on('message', async (msg: any) => {
    if (msg.type === 'call') {
      try {
        if (worker !== w) throw new Error('React context lost');
        const fn = (m as any)[msg.fn]; if (typeof fn !== 'function') throw new Error(`no native function ${msg.fn}`);
        const value = await fn.apply(m, msg.args);
        if (worker === w) w.postMessage({ type: 'result', id: msg.id, ok: true, value: value ?? null });
      } catch (e: any) { if (worker === w) w.postMessage({ type: 'result', id: msg.id, ok: false, message: e?.message ?? String(e), code: e?.code ?? null }); }
      if (msg.fn !== 'wasCancelledAsync') out({ ev: 'native-call', fn: msg.fn, runtimeId });
    } else if (msg.type === 'command-result') { pendingCommands.get(msg.id)?.(msg.ok ? msg.value : { error: msg.message }); pendingCommands.delete(msg.id); }
    else out({ ev: msg.type, runtimeId, ...msg });
  });
  w.on('error', (e) => out({ ev: 'js-error', runtimeId, message: e.message, stack: e.stack?.split('\n').slice(0, 6) }));
  w.on('exit', (code) => out({ ev: 'js-exit', runtimeId, code }));
}
function command(name: string, args: unknown = {}): Promise<unknown> {
  const id = ++commandSeq; const w = worker!;
  return new Promise((r) => { pendingCommands.set(id, r); w.postMessage({ type: 'command', id, name, args }); });
}

const handlers: Record<string, (a: any) => Promise<unknown> | unknown> = {
  async jsReload(a) {
    // React instance teardown: module OnDestroy runs before the new runtime's OnCreate.
    const old = worker; mod?.destroy(); worker = null; mod = null;
    await old?.terminate();
    startJs(a ?? {});
    return { reloaded: true };
  },
  home() { mod?.onActivityEntersBackground(); worker?.postMessage({ type: 'appState', state: 'background' }); return { foreground: false }; },
  returnToApp() { mod?.onActivityEntersForeground(); worker?.postMessage({ type: 'appState', state: 'active' }); return { foreground: true }; },
  /** The user taps Cancel on the upload notification (PendingIntent → UploadService.onStartCommand(CANCEL)). */
  tapCancel(a) { const intentOwner = a?.intentOwner !== undefined ? a.intentOwner : service.cancelIntentOwner(); service.startCommand('cancel', intentOwner); return { tapped: true }; },
  /** Cancel is tapped and the process dies before JavaScript observes it (README: receipts survive this). */
  tapCancelAndDie() {
    worker = null; // nothing from here reaches the JS runtime
    service.startCommand('cancel', service.cancelIntentOwner());
    process.kill(process.pid, 'SIGKILL');
    return {};
  },
  cancelIntentOwner() { return { owner: service.cancelIntentOwner() }; },
  native() { return { engine: runtime.engine().inspect(), running: runtime.running, notification: service.notification, boundOwner: mod?.boundOwner ?? null, onUserCancelSet: runtime.onUserCancel !== null }; },
  wasCancelled(a) { return { cancelled: runtime.wasCancelled(a.key) }; },
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg: { id: number; cmd: string; args?: unknown };
  try { msg = JSON.parse(line); } catch { return; }
  let result: unknown;
  try { result = handlers[msg.cmd] ? await handlers[msg.cmd]!(msg.args) : await command(msg.cmd, msg.args); }
  catch (e) { result = { error: e instanceof Error ? e.message : String(e) }; }
  out({ ev: 'reply', id: msg.id, cmd: msg.cmd, result });
});
startJs({ preDispatchBarrier: cfg.preDispatchBarrier });
out({ ev: 'process-start' });

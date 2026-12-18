// The worker side of the RN bridge model: async calls into the native model on
// the main thread, native events back, and orchestrator commands.
import { parentPort, workerData } from 'node:worker_threads';
export const APP_DIR: string = workerData.appDir;
export const RUNTIME_ID: number = workerData.runtimeId;
type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
let seq = 0;
const pending = new Map<number, Pending>();
const nativeListeners = new Map<string, Set<(p: unknown) => void>>();
export const counters = { nativeListeners: { onUploadProgress: 0, onUploadCancelled: 0 } as Record<string, number>, authSubscriptions: 0, appStateSubscriptions: 0, droppedEvents: 0 };
export const commands = new Map<string, (args: any) => Promise<unknown> | unknown>();
export const appStateListeners = new Set<(state: string) => void>();
export function post(message: Record<string, unknown>) { parentPort!.postMessage(message); }
export function callNative(fn: string, args: unknown[]): Promise<any> {
  const id = ++seq;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); post({ type: 'call', id, fn, args }); });
}
export function addNativeListener(event: string, listener: (p: unknown) => void) {
  const set = nativeListeners.get(event) ?? new Set(); nativeListeners.set(event, set);
  set.add(listener); counters.nativeListeners[event] = (counters.nativeListeners[event] ?? 0) + 1;
  return { remove() { if (set.delete(listener)) counters.nativeListeners[event]!--; } };
}
parentPort!.on('message', async (m: any) => {
  if (m.type === 'result') {
    const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
    if (m.ok) p.resolve(m.value); else p.reject(Object.assign(new Error(m.message), { code: m.code }));
  } else if (m.type === 'event') {
    const set = nativeListeners.get(m.name);
    if (!set || set.size === 0) { counters.droppedEvents++; return; }
    for (const l of [...set]) { try { l(m.payload); } catch { /* a listener must not break dispatch */ } }
  } else if (m.type === 'appState') {
    for (const l of [...appStateListeners]) l(m.state);
  } else if (m.type === 'command') {
    const handler = commands.get(m.name);
    try { post({ type: 'command-result', id: m.id, ok: true, value: handler ? await handler(m.args ?? {}) : { error: 'unknown command' } }); }
    catch (e) { post({ type: 'command-result', id: m.id, ok: false, message: e instanceof Error ? e.message : String(e) }); }
  }
});

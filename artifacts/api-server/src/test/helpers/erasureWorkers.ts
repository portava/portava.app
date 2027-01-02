/** Starts, stops and talks to erasureWorker.ts processes. Not a test file. */
import { fork, type ChildProcess } from 'node:child_process';
import type { Stop } from './erasureWorker.js';
import { fileURLToPath } from 'node:url';

export interface Run<Value = any> {
  /** The result, or null when the process died first. */
  result: Promise<Value | null>;
  /** Rejects when the run ends without ever pausing there. */
  paused: Promise<string>;
  resume(): void;
}
export interface Worker { name: string; run<Value = any>(command: string, args: unknown[], ...stops: Stop[]): Run<Value>; alive(): boolean }

/** Why a run ended early, so that a test that waits for its pause fails with the reason: the steps of an attempt that failed, or the error. */
const whyEarly = (value: any) => (Array.isArray(value?.steps) ? value.steps as Array<{ step: string; ok: boolean; error?: string }> : [])
  .filter(({ ok }) => !ok).map(({ step, error }) => `${step} (${error ?? 'no reason'})`).join(', ');

export function erasureWorkers(databaseUrl: string, providerUrl: string) {
  const children = new Set<ChildProcess>(); let started = 0;
  /** With `logs`, the worker logs everything it can, and the lines land there. */
  async function start(logs?: string[]): Promise<Worker> {
    const name = `w${++started}`;
    // The isolated PostgreSQL harness may use a passfile. Keep the child on
    // the same local fixture without forwarding the rest of the environment.
    const passfile = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(databaseUrl).hostname)
      ? process.env.PGPASSFILE : undefined;
    const child = fork(fileURLToPath(new URL('./erasureWorker.ts', import.meta.url)), [databaseUrl, providerUrl, name],
      { stdio: ['ignore', logs ? 'pipe' : 'inherit', 'inherit', 'ipc'], env: { PGPASSFILE: passfile, PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: 'test', LOG_LEVEL: logs ? 'trace' : 'silent' } });
    child.stdout?.on('data', chunk => logs!.push(String(chunk)));
    children.add(child);
    const ended = new Promise<string>(done => child.once('exit', (code, signal) => { children.delete(child); done(signal ?? String(code)); }));
    let runs = 0;
    await new Promise<void>((ready, failed) => {
      child.on('message', (message: any) => { if (message.ready) ready(); });
      void ended.then(how => failed(new Error(`Worker ${name} ended before it was ready (${how})`)));
    });
    return { name, alive: () => children.has(child), run(command, args, ...stops) {
      const run = ++runs; let hear: (call: string) => void, missed: (error: Error) => void;
      const paused = new Promise<string>((done, failed) => { hear = done; missed = failed; });
      paused.catch(() => {});
      const result = new Promise<any>((done, failed) => {
        const listen = (message: any) => {
          if (message.paused) { hear(message.paused); return; }
          if (message.done !== run) return;
          child.off('message', listen);
          if (message.error) failed(new Error(message.error)); else done(message.value);
        };
        child.on('message', listen);
        void ended.then(how => (how === 'SIGKILL' ? done(null) : failed(new Error(`Worker ${name} ended unexpectedly (${how})`))));
      });
      void result.then(whyEarly, (error: Error) => error.message).then(why => missed(new Error(`${command} ended without reaching the pause${why && `: ${why}`}`)));
      child.send({ run, command, args, stops });
      return { result, paused, resume: () => { child.send({ resume: true }); } };
    } };
  }
  return { start, async close() {
    await Promise.all([...children].map(child => new Promise<void>(done => { child.once('exit', () => done()); child.kill('SIGKILL'); })));
  } };
}

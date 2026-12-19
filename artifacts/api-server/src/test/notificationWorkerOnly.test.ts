/**
 * Worker-only mode (owner decision B, 2026-12-18): lib/notificationWorkerOnly.ts.
 * The loop runs the dispatcher's recovery pass and the push retry pass and nothing else,
 * stops without cutting a pass off, and can end by itself once nothing is waiting.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { notificationBacklog, startNotificationWorkerOnly } from "../lib/notificationWorkerOnly.js";

const DB = {} as never;
const EMPTY = { unstarted: 0, retries: 0, startedUnconfirmed: 0 };
const tick = (ms = 15) => new Promise<void>((r) => setTimeout(r, ms));
function gate() { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; }

describe("worker-only mode", () => {
  it("runs both passes, again and again, until it is stopped", async () => {
    const seen: string[] = [];
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5,
      recover: async () => { seen.push("recover"); }, retry: async () => { seen.push("retry"); } });
    await tick(40);
    assert.equal(await worker.stop(), "drained");
    assert.equal(await worker.done, "stopped");
    assert.ok(seen.filter((s) => s === "recover").length >= 2 && seen.filter((s) => s === "retry").length >= 2, seen.join());
    const after = seen.length;
    await tick(30);
    assert.equal(seen.length, after, "no pass starts after the stop");
  });

  it("a stop waits for the retry pass in flight and for a recovery pass that is still sending", async () => {
    for (const held of ["retry", "recover"] as const) {
      const g = gate();
      let finished = false;
      const slow = async () => { await g.wait; finished = true; };
      const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5,
        recover: held === "recover" ? slow : async () => {}, retry: held === "retry" ? slow : async () => {} });
      await tick();
      const stopping = worker.stop(5_000);
      let stopped: string | null = null;
      void stopping.then((r) => { stopped = r; });
      await tick(30);
      assert.equal(stopped, null, `${held}: still waiting for the pass`);
      g.open();
      assert.equal(await stopping, "drained");
      assert.equal(finished, true);
    }
  });

  it("a pass that outlasts the limit is reported as unfinished, not cut off and not called drained", async () => {
    const g = gate();
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, recover: async () => {}, retry: () => g.wait });
    await tick();
    assert.equal(await worker.stop(30), "unfinished");
    g.open();
    assert.equal(await worker.done, "stopped");
  });

  // Review of d688d2632: a stop between two passes ended `done` while a first dispatch was still sending.
  it("a stop between two passes waits for a first dispatch that is still sending; `done` does not end before it either", async () => {
    const g = gate();
    let sent = false;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 60_000, recover: async () => { await g.wait; sent = true; }, retry: async () => {} });
    await tick(30); // the retry pass is over, the loop sleeps, the first dispatch is still sending
    let doneEnded = false, stopEnded = false;
    void worker.done.then(() => { doneEnded = true; });
    const stopping = worker.stop(5_000);
    void stopping.then(() => { stopEnded = true; });
    await tick(60);
    assert.deepEqual([doneEnded, stopEnded, sent], [false, false, false]);
    g.open();
    assert.equal(await stopping, "drained");
    assert.deepEqual([await worker.done, sent], ["stopped", true]);
  });

  it("with exitWhenEmpty a stalled first dispatch does not hold up the retries, and the loop is not empty while it sends", async () => {
    const g = gate();
    let retries = 0;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, exitWhenEmpty: true, recover: () => g.wait, retry: async () => { retries++; }, backlog: async () => EMPTY });
    let ended = false;
    void worker.done.then(() => { ended = true; });
    await tick(60);
    assert.ok(retries >= 4, `retries ran ${retries} times while the first dispatch stalled`);
    assert.equal(ended, false, "the backlog reads empty, but a first dispatch is still sending");
    g.open();
    assert.equal(await worker.done, "emptied");
  });

  it("empty with started first dispatches never confirmed still ends, and reports how many", async () => {
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, exitWhenEmpty: true, recover: async () => {}, retry: async () => {},
      backlog: async () => ({ unstarted: 0, retries: 0, startedUnconfirmed: 2 }) });
    assert.equal(await worker.done, "emptied");
    assert.deepEqual(worker.lastBacklog(), { unstarted: 0, retries: 0, startedUnconfirmed: 2 });
  });

  it("a recovery pass that stalls does not hold up the retries", async () => {
    let retries = 0;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, recover: () => new Promise<void>(() => {}), retry: async () => { retries++; } });
    await tick(40);
    assert.ok(retries >= 3, `retries ran ${retries} times`);
    assert.equal(await worker.stop(20), "unfinished", "and the stalled first dispatch is reported at the stop");
  });

  it("a pass that throws is logged and the loop goes on", async () => {
    let retries = 0;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5,
      recover: async () => { throw new Error("handoff unreadable"); }, retry: async () => { retries++; throw new Error("queue unreadable"); } });
    await tick(40);
    assert.ok(retries >= 3);
    assert.equal(await worker.stop(), "drained");
  });

  it("with exitWhenEmpty it ends by itself once nothing is waiting, and not before", async () => {
    const left = [{ unstarted: 1, retries: 2, startedUnconfirmed: 0 }, { unstarted: 0, retries: 1, startedUnconfirmed: 0 }, EMPTY];
    let passes = 0;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, exitWhenEmpty: true,
      recover: async () => {}, retry: async () => { passes++; }, backlog: async () => left.shift() ?? EMPTY });
    assert.equal(await worker.done, "emptied");
    assert.equal(passes, 3);
  });

  it("a backlog that cannot be read is not taken as empty", async () => {
    let reads = 0;
    const worker = startNotificationWorkerOnly({ db: () => DB, pollMs: 5, exitWhenEmpty: true,
      recover: async () => {}, retry: async () => {}, backlog: async () => { reads++; return reads < 4 ? null : EMPTY; } });
    assert.equal(await worker.done, "emptied");
    assert.equal(reads, 4);
  });

  it("while the service client is not configured no pass runs", async () => {
    let passes = 0;
    const worker = startNotificationWorkerOnly({ db: () => null, pollMs: 5, recover: async () => { passes++; }, retry: async () => { passes++; } });
    await tick(30);
    assert.equal(await worker.stop(), "drained");
    assert.equal(passes, 0);
  });

  it("the backlog counts handoff rows without a start and retry rows queued or in processing; an error gives null", async () => {
    const calls: string[] = [];
    const db = (counts: Record<string, number | null>) => ({ from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        is: (col: string, v: unknown) => { calls.push(`${table}.${col} is ${v}`); return chain; },
        in: (col: string, v: unknown[]) => { calls.push(`${table}.${col} in ${v.join("|")}`); return chain; },
        not: (col: string, op: string, v: unknown) => { calls.push(`${table}.${col} not ${op} ${v}`); return chain; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(counts[table] === null ? { count: null, error: { message: "unreadable" } } : { count: counts[table], error: null }).then(ok),
      };
      return chain;
    } }) as never;
    assert.deepEqual(await notificationBacklog(db({ notification_dispatch_pending: 2, push_retry_queue: 3 })), { unstarted: 2, retries: 3, startedUnconfirmed: 2 });
    assert.deepEqual(calls, ["notification_dispatch_pending.started_at is null", "push_retry_queue.status in queued|processing", "notification_dispatch_pending.started_at not is null"]);
    assert.equal(await notificationBacklog(db({ notification_dispatch_pending: 0, push_retry_queue: null })), null);
  });

  it("the entry script as a process: SIGTERM ends it with exit code 0; without a database it refuses to start", { timeout: 90_000 }, async () => {
    const script = fileURLToPath(new URL("../scripts/runNotificationWorker.ts", import.meta.url));
    const run = (env: Record<string, string>) => {
      const child = spawn(process.execPath, ["--import", "tsx/esm", script], { env: { PATH: process.env.PATH!, NODE_ENV: "test", ...env }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.on("data", (c) => { out += c; });
      child.stderr.on("data", (c) => { err += c; });
      return { child, text: () => out, errors: () => err, exited: new Promise<number | null>((r) => child.once("exit", (code) => r(code))) };
    };
    // A closed port causes the client to back off longer than the shutdown
    // deadline. Hold a real request open instead, then finish it after SIGTERM.
    const gateOpen = gate();
    let received = false;
    const server = createServer(async (_req, res) => {
      received = true;
      await gateOpen.wait;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("[]");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const worker = run({ SUPABASE_URL: "http://127.0.0.1:" + address.port, SUPABASE_SERVICE_ROLE_KEY: "dummy" });
    try {
      for (let i = 0; i < 600 && (!received || !worker.text().includes("worker-only: started")); i++) await tick(100);
      assert.match(worker.text(), /worker-only: started/, worker.errors());
      assert.ok(received, "worker has an in-flight request");
      assert.ok(worker.child.kill("SIGTERM"));
      await tick(100);
      assert.equal(worker.child.exitCode, null);
      gateOpen.open();
      assert.equal(await worker.exited, 0, worker.text() + worker.errors());
      assert.match(worker.text(), /\{"state":"ended","pass":"drained"\}/);
    } finally {
      gateOpen.open();
      if (worker.child.exitCode === null) worker.child.kill("SIGKILL");
      server.close();
      server.closeAllConnections();
    }

    const unconfigured = run({ SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" });
    assert.equal(await unconfigured.exited, 1);
    assert.match(unconfigured.errors(), /worker_database_unconfigured/);
  });

  it("the entry script opens no port and starts no scheduler", () => {
    for (const file of ["../scripts/runNotificationWorker.ts", "../lib/notificationWorkerOnly.ts"]) {
      const code = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      assert.doesNotMatch(code, /\.listen\(|from "\.\.\/app\.js"|from "\.\/app\.js"|Scheduler|setInterval|express/, file);
    }
  });
});

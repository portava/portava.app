/**
 * Worker-only mode (owner decision B, 2026-12-18): lib/notificationWorkerOnly.ts and its entry,
 * scripts/runNotificationWorker.ts. The loop runs the dispatcher's recovery pass and the push
 * retry pass and nothing else, stops without cutting a send off, and can end by itself once
 * nothing is waiting.
 *
 * The entry is also run as a real process, against a stand-in for the database API that this
 * file starts on 127.0.0.1 and that answers every read with "no rows". Nothing leaves this machine.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, describe, it } from "node:test";
import { migrationContracts } from "../lib/capability/v2MigrationContracts.js";
import { WORKER_ONLY_STOP_LIMIT_MAX_MS, WORKER_ONLY_STOP_LIMIT_MS, type WorkerBacklog, notificationBacklog, startNotificationWorkerOnly, workerStopLimitMs } from "../lib/notificationWorkerOnly.js";
import { recoverNotificationDispatches } from "../services/notifications/NotificationDispatch.js";
import { workerSchemaRefusal } from "../scripts/runNotificationWorker.js";

const DB = {} as never;
const EMPTY = { unstarted: 0, retries: 0, retriesAsked: 0, startedUnconfirmed: 0, alarmsOwed: 0 }; // alarmsOwed: review repair 8 of 2026-12-19
const tick = (ms = 15) => new Promise<void>((r) => setTimeout(r, ms)); /** Waits for passes to have run, three seconds at most: a busy machine runs fewer of them in a fixed time. */ const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await tick(10); };
function gate() { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; }

describe("worker-only mode", () => {
  // A test that fails before its own stop must not leave a loop running: the file would never end.
  const started: Array<ReturnType<typeof startNotificationWorkerOnly>> = [];
  const start = (o: Parameters<typeof startNotificationWorkerOnly>[0]) => { const worker = startNotificationWorkerOnly(o); started.push(worker); return worker; };
  afterEach(async () => { for (const worker of started.splice(0)) await worker.stop(1); });

  it("runs both passes, again and again, until it is stopped", async () => {
    const seen: string[] = [];
    const worker = start({ db: () => DB, pollMs: 5,
      recover: async () => { seen.push("recover"); }, retry: async () => { seen.push("retry"); } });
    await tick(40); await until(() => seen.filter((s) => s === "recover").length >= 2 && seen.filter((s) => s === "retry").length >= 2);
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
      const worker = start({ db: () => DB, pollMs: 5,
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
    const worker = start({ db: () => DB, pollMs: 5, recover: async () => {}, retry: () => g.wait });
    await tick();
    assert.equal(await worker.stop(30), "unfinished");
    g.open();
    assert.equal(await worker.done, "stopped");
  });

  // Review of d688d2632: a stop between two passes ended `done` while a first dispatch was still sending.
  it("a stop between two passes waits for a first dispatch that is still sending; `done` does not end before it either", async () => {
    const g = gate();
    let sent = false;
    const worker = start({ db: () => DB, pollMs: 60_000, recover: async () => { await g.wait; sent = true; }, retry: async () => {} });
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
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, recover: () => g.wait, retry: async () => { retries++; }, backlog: async () => EMPTY });
    let ended = false;
    void worker.done.then(() => { ended = true; });
    await tick(60); await until(() => retries >= 4);
    assert.ok(retries >= 4, `retries ran ${retries} times while the first dispatch stalled`);
    assert.equal(ended, false, "the backlog reads empty, but a first dispatch is still sending");
    g.open();
    assert.equal(await worker.done, "emptied");
  });

  it("empty with started first dispatches never confirmed still ends, and reports how many", async () => {
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, recover: async () => {}, retry: async () => {},
      confirmEmptyAfterMs: 1, backlog: async () => ({ ...EMPTY, startedUnconfirmed: 2 }) });
    assert.equal(await worker.done, "emptied");
    assert.deepEqual(worker.lastBacklog(), { ...EMPTY, startedUnconfirmed: 2 });
  });

  it("a recovery pass that stalls does not hold up the retries", async () => {
    let retries = 0;
    const worker = start({ db: () => DB, pollMs: 5, recover: () => new Promise<void>(() => {}), retry: async () => { retries++; } });
    await tick(40); await until(() => retries >= 3);
    assert.ok(retries >= 3, `retries ran ${retries} times`);
    assert.equal(await worker.stop(20), "unfinished", "and the stalled first dispatch is reported at the stop");
  });

  it("a pass that throws is logged and the loop goes on", async () => {
    let retries = 0;
    const worker = start({ db: () => DB, pollMs: 5,
      recover: async () => { throw new Error("handoff unreadable"); }, retry: async () => { retries++; throw new Error("queue unreadable"); } });
    await tick(40); await until(() => retries >= 3);
    assert.ok(retries >= 3);
    assert.equal(await worker.stop(), "drained");
  });

  it("with exitWhenEmpty it ends by itself once nothing is waiting, and not before", async () => {
    const left = [{ ...EMPTY, unstarted: 1, retries: 2 }, { ...EMPTY, retries: 1 }, EMPTY, EMPTY];
    let passes = 0;
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, reportEveryMs: 0,
      recover: async () => {}, retry: async () => { passes++; }, backlog: async () => left.shift() ?? EMPTY });
    assert.equal(await worker.done, "emptied");
    assert.equal(passes, 3);
  });

  // Review of 8d950dfe9: one read that says "empty" between two writes of another process is not enough.
  it("one empty read is not believed: the backlog is read a second time before the loop ends", async () => {
    const left = [EMPTY, { ...EMPTY, retries: 1 }, EMPTY, EMPTY];
    let reads = 0, passes = 0;
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, reportEveryMs: 0,
      recover: async () => {}, retry: async () => { passes++; }, backlog: async () => { reads++; return left.shift() ?? EMPTY; } });
    assert.equal(await worker.done, "emptied");
    assert.deepEqual([reads, passes], [4, 2], "the first empty read was followed by one that was not; the loop went on");
  });

  it("a backlog that cannot be read is not taken as empty", async () => {
    let reads = 0;
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, reportEveryMs: 0,
      recover: async () => {}, retry: async () => {}, backlog: async () => { reads++; if (reads === 2) throw new Error("connection reset"); return reads < 4 ? null : EMPTY; } });
    assert.equal(await worker.done, "emptied");
    assert.equal(reads, 5, "three unreadable answers, one of them thrown, then two that agree");
  });

  it("a retry pass that takes longer than a tick does not keep a drain from ending", async () => {
    let running = 0;
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, reportEveryMs: 0, recover: async () => {},
      retry: async () => { running++; await tick(25); running--; }, backlog: async () => EMPTY });
    assert.equal(await Promise.race([worker.done, tick(2_000).then(() => "never ended")]), "emptied");
    assert.equal(running, 0, "and it ended in a moment with no pass running");
  });

  // Review of 8d950dfe9: the loop awaited each retry pass, so one push that hung stopped every retry.
  it("every tick starts a retry pass though an earlier one hangs; the stop reports the one that never ended", async () => {
    let started = 0;
    const worker = start({ db: () => DB, pollMs: 5, recover: async () => {},
      retry: () => (++started === 1 ? new Promise<void>(() => {}) : Promise.resolve()) });
    await tick(60); await until(() => started >= 4);
    assert.ok(started >= 4, `retry passes started: ${started}`);
    assert.equal(await worker.stop(20), "unfinished");
  });

  it("with exitWhenEmpty a retry pass that hangs keeps the loop from calling itself empty, and later passes still run", async () => {
    let started = 0;
    const g = gate();
    const worker = start({ db: () => DB, pollMs: 5, exitWhenEmpty: true, confirmEmptyAfterMs: 1, settleMs: 1, recover: async () => {},
      retry: () => (++started === 1 ? g.wait : Promise.resolve()), backlog: async () => EMPTY });
    let ended = false;
    void worker.done.then(() => { ended = true; });
    await tick(60); await until(() => started >= 4);
    assert.ok(started >= 4, `retry passes started: ${started}`);
    assert.equal(ended, false, "a pass of its own is still running");
    g.open();
    assert.equal(await worker.done, "emptied");
  });

  it("only one recovery pass runs at a time, however long it takes", async () => {
    let running = 0, most = 0, started = 0;
    const g = gate();
    const worker = start({ db: () => DB, pollMs: 5, retry: async () => {},
      recover: async () => { started++; most = Math.max(most, ++running); await g.wait; running--; } });
    await tick(60);
    assert.deepEqual([started, most], [1, 1]);
    g.open();
    await tick(30); await until(() => started >= 2);
    assert.ok(started >= 2, "and the next one starts once it has ended");
    assert.equal(await worker.stop(), "drained");
  });

  it("both passes are handed the stop, and it turns true the moment a stop is asked for", async () => {
    const seen: Array<() => boolean> = [];
    const g = gate();
    const worker = start({ db: () => DB, pollMs: 60_000,
      recover: async (_db, stopping) => { seen.push(stopping); await g.wait; }, retry: async (_db, stopping) => { seen.push(stopping); await g.wait; } });
    await tick();
    assert.deepEqual(seen.map((stopping) => stopping()), [false, false]);
    const stopping = worker.stop(5_000);
    assert.deepEqual(seen.map((asked) => asked()), [true, true], "a pass in flight learns of the stop before its next claim");
    assert.equal(worker.stop(1), stopping, "a second stop changes nothing: same answer, same limit");
    g.open();
    assert.equal(await stopping, "drained");
  });

  it("the recovery pass reads nothing once it is told to stop", async () => {
    let reads = 0;
    await recoverNotificationDispatches({ from: () => { reads++; throw new Error("not read"); } } as never, () => true);
    assert.equal(reads, 0);
  });

  it("what is left is read from a timer of its own: without exitWhenEmpty, and while a pass hangs", async () => {
    let reads = 0, switches = 0;
    const worker = start({ db: () => DB, pollMs: 5, reportEveryMs: 10, recover: () => new Promise<void>(() => {}), retry: () => new Promise<void>(() => {}),
      backlog: async () => { reads++; return { ...EMPTY, retries: 3 }; }, pushSwitch: async () => { switches++; return "off"; } });
    await tick(80); await until(() => reads >= 3 && switches >= 3);
    assert.ok(reads >= 3 && switches >= 3, `backlog read ${reads} times, the push switch ${switches} times`);
    assert.equal(await worker.stop(10), "unfinished");
    assert.deepEqual(await worker.whatIsLeft(), { ...EMPTY, retries: 3 });
    const stoppedReads = reads;
    await tick(60);
    assert.equal(reads, stoppedReads, "an unfinished stop must retire the periodic reporter");
  });

  it("the stop limit: the default for anything that is not a positive number, and never above the cap", () => {
    assert.deepEqual([undefined, "", "abc", "0", "-5", 0, NaN].map(workerStopLimitMs), Array(7).fill(WORKER_ONLY_STOP_LIMIT_MS));
    assert.deepEqual(["400", 400, "86400000", Infinity].map(workerStopLimitMs), [400, 400, WORKER_ONLY_STOP_LIMIT_MAX_MS, WORKER_ONLY_STOP_LIMIT_MS]);
  });

  it("while the service client is not configured no pass runs", async () => {
    let passes = 0;
    const worker = start({ db: () => null, pollMs: 5, recover: async () => { passes++; }, retry: async () => { passes++; } });
    await tick(30);
    assert.equal(await worker.stop(), "drained");
    assert.equal(passes, 0);
  });

  it("the backlog counts handoff rows without a start, retry rows queued or in processing, and of those the ones asked about; an error gives null", async () => {
    const calls: string[] = [];
    const db = (counts: Record<string, number | null>) => ({ from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        is: (col: string, v: unknown) => { calls.push(`${table}.${col} is ${v}`); return chain; },
        in: (col: string, v: unknown[]) => { calls.push(`${table}.${col} in ${v.join("|")}`); return chain; },
        eq: (col: string, v: unknown) => { calls.push(`${table}.${col} = ${v}`); return chain; },
        not: (col: string, op: string, v: unknown) => { calls.push(`${table}.${col} not ${op} ${v}`); return chain; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(counts[table] === null ? { count: null, error: { message: "unreadable" } } : { count: counts[table], error: null }).then(ok),
      };
      return chain;
    } }) as never;
    // This double counts by table, so the owed alarms read the queue's 3, plus the 1 loss a provider receipt reported whose alarm is owed (R6-B).
    assert.deepEqual(await notificationBacklog(db({ notification_dispatch_pending: 2, push_retry_queue: 3, notification_delivery_attempts: 1 })), { unstarted: 2, retries: 3, retriesAsked: 3, startedUnconfirmed: 2, alarmsOwed: 4 });
    assert.deepEqual(calls, ["notification_dispatch_pending.started_at is null", "push_retry_queue.status in queued|processing",
      "push_retry_queue.status = processing", "push_retry_queue.payload->>asked = true", "notification_dispatch_pending.started_at not is null",
      "push_retry_queue.status = failed", "push_retry_queue.payload->>alarmOwed = true", // the owed alarms of ended rows (review repair 8)
      "notification_delivery_attempts.channel = push", "notification_delivery_attempts.status = failed", "notification_delivery_attempts.metadata->>alarmOwed = true"]);
    assert.equal(await notificationBacklog(db({ notification_dispatch_pending: 0, push_retry_queue: null, notification_delivery_attempts: 0 })), null);
    assert.equal(await notificationBacklog(db({ notification_dispatch_pending: 0, push_retry_queue: 0, notification_delivery_attempts: null })), null, "unreadable owed receipt alarms: not empty");
  });

  it("the start check: a missing receipt and an unreadable one are told apart, and both refuse", async () => {
    const db = (answers: Record<string, unknown>) => ({ from: (table: string) => ({ select: () => ({ limit: () => {
      const answer = answers[table];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    } }) }) }) as never;
    const ok = { data: [], error: null };
    assert.equal(await workerSchemaRefusal(db({ notification_dispatch_pending: ok, push_retry_queue: ok })), null);
    const missing = { data: null, error: { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." } };
    assert.equal(await workerSchemaRefusal(db({ notification_dispatch_pending: missing, push_retry_queue: ok })), "worker_schema_missing", "4362");
    assert.equal(await workerSchemaRefusal(db({ notification_dispatch_pending: ok, push_retry_queue: missing })), "worker_schema_missing", "4387");
    assert.equal(await workerSchemaRefusal(db({ notification_dispatch_pending: ok, push_retry_queue: { data: null, error: { code: "SCHEMA_UNKNOWN" } } })), "worker_schema_unreadable");
    assert.equal(await workerSchemaRefusal(db({ notification_dispatch_pending: new Error("fetch failed"), push_retry_queue: ok })), "worker_schema_unreadable");
  });

});

// The entry as a real process (review of 8d950dfe9). Each process gets a stand-in of its own.
describe("the worker-only entry as a process", () => {
  const SCRIPT = fileURLToPath(new URL("../scripts/runNotificationWorker.ts", import.meta.url));
  type Counts = { unstarted: number; retries: number; asked: number; started: number };
  interface Ended { state?: string; pass?: string; emptied?: boolean; signal?: string; left?: WorkerBacklog; startedUnconfirmed?: number; exitCode?: number }
  interface StandIn { origin: string; seen: string[]; close(): void }
  const open: StandIn[] = [];
  const temp: string[] = [];
  const children: Array<ReturnType<typeof spawn>> = [];
  // A process a failed test left running is ended here, so that the file ends.
  after(() => { for (const child of children) child.kill("SIGKILL"); for (const s of open) s.close(); for (const dir of temp) rmSync(dir, { recursive: true, force: true }); });

  /** Answers as the database API would for a database with every reviewed receipt, no rows, and the given counts. */
  async function standIn(o: { counts?: Partial<Counts>; pushOn?: boolean; missing?: string[]; hold?: (what: string) => Promise<void> | void } = {}): Promise<StandIn> {
    const counts: Counts = { unstarted: 0, retries: 0, asked: 0, started: 0, ...o.counts };
    const seen: string[] = [];
    const server: Server = createServer((req, res) => { void (async () => {
      req.resume();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const table = url.pathname.replace(/^\/rest\/v1\//, "");
      const search = decodeURIComponent(url.search);
      const what = `${req.method} ${table}${search.includes("notice:") ? " page" : ""}`;
      seen.push(what);
      await o.hold?.(what);
      const answer = (body: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(200, { "content-type": "application/json", ...headers });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
      };
      if (table === "schema_migration_ledger") {
        answer(migrationContracts.filter(([filename]) => !o.missing?.includes(filename)).map(([filename, checksum]) => ({ filename, checksum })));
      } else if (table === "feature_flags") {
        const row = { enabled: o.pushOn !== false };
        answer(String(req.headers.accept).includes("vnd.pgrst.object") ? row : [row]);
      } else {
        const count = table === "notification_dispatch_pending" ? (search.includes("started_at=is.null") ? counts.unstarted : search.includes("started_at=not.is.null") ? counts.started : 0)
          : table === "push_retry_queue" ? (search.includes("asked") ? counts.asked : search.includes("status=in.") ? counts.retries : 0) : 0;
        answer([], { "content-range": `*/${count}` });
      }
    })(); });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const s: StandIn = { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen, close: () => { server.closeAllConnections(); server.close(); } };
    open.push(s);
    return s;
  }

  // A parent can signal as soon as the first byte is visible. Observe the
  // listeners at the write itself so a slow parent cannot hide a startup race.
  const readinessProbe = "data:text/javascript," + encodeURIComponent(`
    const write = process.stdout.write;
    process.stdout.write = function (line, ...rest) {
      if (String(line).startsWith('{"state":"started"')) {
        const missing = ["SIGTERM", "SIGINT", "SIGHUP"].filter(name => !process.listenerCount(name));
        process.stderr.write("missing stop listeners: " + JSON.stringify(missing) + "\\n");
      }
      return write.call(this, line, ...rest);
    };
  `);
  function run(database: string, env: Record<string, string> = {}, script = SCRIPT, probe = false) {
    const child = spawn(process.execPath, ["--import", "tsx/esm", ...(probe ? ["--import", readinessProbe] : []), script], {
      env: { PATH: process.env.PATH!, NODE_ENV: "test", SUPABASE_URL: database, SUPABASE_SERVICE_ROLE_KEY: database ? "dummy" : "", ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "", err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
    const all = (): string => `${out}\n${err}`;
    return {
      child, exited, out: () => out, err: () => err, all,
      async until(text: string | RegExp, seconds = 90): Promise<void> {
        for (let i = 0; i < seconds * 10 && !(typeof text === "string" ? all().includes(text) : text.test(all())); i++) await tick(100);
        assert.match(all(), typeof text === "string" ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : text);
      },
      /** The line the entry ends with: how it ended and what is left. */
      ended: (): Ended => JSON.parse(out.split("\n").filter((line) => line.startsWith('{"state":"ended"')).at(-1) ?? "{}") as Ended,
    };
  }
  const STARTED = '{"state":"started"';

  it("the same signal twice does not end it; it waits for the pass in flight; one recovery pass at a time; what is left is printed without the switch", { timeout: 240_000 }, async () => {
    const g = gate();
    const db = await standIn({ hold: (what) => (what.endsWith(" page") ? g.wait : undefined) });
    const worker = run(db.origin);
    await worker.until(STARTED);
    const pages = (): number => db.seen.filter((what) => what.endsWith(" page")).length;
    for (let i = 0; i < 300 && pages() === 0; i++) await tick(100);
    assert.equal(pages(), 1, "the recovery pass is reading its page, and the stand-in holds the answer");
    // Two more ticks of five seconds: retries go on, no second recovery pass starts, and the report has run.
    await worker.until("this is what is left", 30);
    await tick(11_000);
    assert.equal(pages(), 1, "one recovery pass at a time");
    assert.ok(db.seen.filter((what) => what === "PATCH push_retry_queue").length >= 3, "retry passes kept starting while the recovery pass hung");

    worker.child.kill("SIGINT");
    await tick(300);
    worker.child.kill("SIGINT"); // what one Ctrl-C through `pnpm run` delivers
    worker.child.kill("SIGHUP");
    assert.equal(await Promise.race([worker.exited, tick(2_000).then(() => "still running")]), "still running", worker.all());
    assert.match(worker.err(), /"signal":"SIGINT","ignored"/);
    assert.match(worker.err(), /"signal":"SIGHUP","ignored"/);
    g.open();
    assert.equal(await worker.exited, 0, worker.all());
    assert.deepEqual(worker.ended(), { state: "ended", pass: "drained", emptied: false, signal: "SIGINT", left: EMPTY, exitCode: 0 });
  });

  it("exit codes: 3 for a signal with work left, also during a drain; 2 and 0 only from a finished drain; the stop limit in use is capped and printed", { timeout: 240_000 }, async () => {
    const [busy, unconfirmed, empty, switchedOff] = await Promise.all([
      standIn({ counts: { retries: 2, asked: 1 } }), standIn({ counts: { started: 1 } }), standIn(), standIn({ counts: { retries: 1 }, pushOn: false }),
    ]);
    const DRAIN = { NOTIFICATION_WORKER_EXIT_WHEN_EMPTY: "true" };
    const stopped = run(busy.origin, {}, SCRIPT, true);
    const two = run(unconfirmed.origin, DRAIN);
    const zero = run(empty.origin, { ...DRAIN, NOTIFICATION_WORKER_STOP_LIMIT_MS: "999999999" });
    const off = run(switchedOff.origin, DRAIN);

    await stopped.until(STARTED);
    stopped.child.kill("SIGTERM");
    assert.equal(await stopped.exited, 3, stopped.all());
    assert.ok(stopped.err().includes("missing stop listeners: []"), stopped.all());
    assert.deepEqual(stopped.ended(), { state: "ended", pass: "drained", emptied: false, signal: "SIGTERM",
      left: { unstarted: 0, retries: 2, retriesAsked: 1, startedUnconfirmed: 0, alarmsOwed: 0 }, exitCode: 3 });

    assert.equal(await two.exited, 2, two.all());
    assert.deepEqual(two.ended(), { state: "ended", pass: "drained", emptied: true, left: { ...EMPTY, startedUnconfirmed: 1 }, startedUnconfirmed: 1, exitCode: 2 });

    assert.equal(await zero.exited, 0, zero.all());
    assert.deepEqual(zero.ended(), { state: "ended", pass: "drained", emptied: true, left: EMPTY, startedUnconfirmed: 0, exitCode: 0 });
    assert.match(zero.out(), new RegExp(`"stopLimitMs":${WORKER_ONLY_STOP_LIMIT_MAX_MS}[,}]`), "a limit above the cap is cut to it and printed");
    assert.match(stopped.out(), new RegExp(`"stopLimitMs":${WORKER_ONLY_STOP_LIMIT_MS}[,}]`));

    // With push switched off a queued retry is kept, not sent: the drain cannot end, and the report says so.
    await off.until("drainCannotEnd", 60);
    assert.equal(off.child.exitCode, null, "still draining");
    off.child.kill("SIGTERM");
    assert.equal(await off.exited, 3, off.all());
    assert.deepEqual([off.ended().emptied, off.ended().left?.retries, off.ended().signal], [false, 1, "SIGTERM"]);
  });

  it("it refuses to start without the receipt of 4362 or 4387, with receipts it cannot read, and without a database", { timeout: 240_000 }, async () => {
    const [no4387, no4362] = await Promise.all([standIn({ missing: ["4387_notification_cutover.sql"] }), standIn({ missing: ["4362_notification_atomic_delivery.sql"] })]);
    // Port 9 is closed: the receipts cannot be read and nothing leaves this machine.
    const runs = [run(no4387.origin), run(no4362.origin), run("http://127.0.0.1:9"), run("")];
    const codes = ["worker_schema_missing", "worker_schema_missing", "worker_schema_unreadable", "worker_database_unconfigured"];
    for (const [i, refused] of runs.entries()) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<string>(resolve => { timer = setTimeout(() => resolve("still running"), 90_000); });
      try {
        assert.equal(await Promise.race([refused.exited, deadline]), 1, refused.all());
      } finally {
        clearTimeout(timer);
      }
      assert.match(refused.err(), new RegExp(`"errorCode":"${codes[i]}"`));
      assert.doesNotMatch(refused.out(), /"state":"started"/);
    }
    for (const db of [no4387, no4362]) assert.deepEqual(db.seen.filter((what) => !what.startsWith("GET ")), [], "refused before any pass: nothing was written or claimed");
  });

  it("started through a symbolic link it runs, and does not end at once with exit code 0", { timeout: 240_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "worker-only-link-"));
    temp.push(dir);
    const link = join(dir, "worker.ts");
    symlinkSync(SCRIPT, link);
    const db = await standIn();
    const worker = run(db.origin, {}, link);
    await worker.until(STARTED);
    worker.child.kill("SIGTERM");
    assert.equal(await worker.exited, 0, worker.all());
    assert.equal(worker.ended().signal, "SIGTERM");
  });

  it("the entry script opens no port and starts no scheduler", () => {
    for (const file of ["../scripts/runNotificationWorker.ts", "../lib/notificationWorkerOnly.ts"]) {
      const code = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      assert.doesNotMatch(code, /\.listen\(|from "\.\.\/app\.js"|from "\.\/app\.js"|Scheduler|setInterval|express/, file);
    }
  });
});

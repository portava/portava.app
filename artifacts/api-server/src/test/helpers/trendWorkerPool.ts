/**
 * trendWorkerPool — the PARENT side of the lab's multi-worker setup: forks
 * helpers/trendWorkerChild.ts processes (real API workers on ephemeral loopback
 * ports), answers their database calls from ONE controlled store, and drives
 * HTTP requests at them. Stopping a worker and starting one with the same name
 * is a restart: its in-process caches are gone, the store is not.
 */
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { ControlledStore } from "./trendControlledStore.js";

const CHILD = fileURLToPath(new URL("./trendWorkerChild.ts", import.meta.url));

export interface Served {
  worker: string;
  status: number;
  body: any;
  /** Served ids in order, with their recommendation ids. */
  rows: Array<{ id: string; recommendationId: string | null }>;
  /** Store reads this request caused, by table (taken between request start and settle). */
  reads: Record<string, number>;
  /** The impression rows this request wrote (rank_events inserts), in position order. */
  impressions: Array<{ item_id: string; position: number; recommendation_id: string | null; session_id: string | null; rediscoveryRetest: number | null }>;
}

interface Worker { name: string; proc: ChildProcess; port: number; acks: Map<number, (result?: unknown) => void> }

export class WorkerPool {
  private workers = new Map<string, Worker>();
  private clockN = 0;
  constructor(private readonly store: ControlledStore, private readonly cwd: string, private now: number, private readonly cacheA: Record<string, unknown[]>) {}

  async start(name: string): Promise<void> {
    const proc = fork(CHILD, [], {
      cwd: this.cwd,
      execArgv: ["--import", "tsx/esm"],
      env: { ...process.env, SESSION_SECRET: "synthetic-only-discovery-walk-local-session-key", TREND_LAB_WORKER: name, TREND_LAB_NOW: String(this.now), TREND_LAB_CACHE_A: JSON.stringify(this.cacheA) },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const w: Worker = { name, proc, port: 0, acks: new Map() };
    const ready = new Promise<number>((resolve, reject) => {
      proc.once("exit", (code) => reject(new Error(`worker ${name} exited ${code} before ready`)));
      proc.on("message", (msg: any) => {
        if (msg?.type === "ready") { resolve(msg.port); return; }
        if (msg?.type === "ack") { w.acks.get(msg.id)?.(msg.result); w.acks.delete(msg.id); return; }
        void this.answer(w, msg);
      });
    });
    w.port = await ready;
    this.workers.set(name, w);
  }

  private async answer(w: Worker, msg: any): Promise<void> {
    let result: unknown;
    try {
      if (msg.type === "query") result = await this.store.run(msg.table, msg.ops, msg.terminal, w.name);
      else if (msg.type === "getUser") { const id = this.store.world.users[msg.token]; result = id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "invalid token" } }; }
      else if (msg.type === "rpc") { this.store.world.writes.push({ table: `rpc:${msg.fn}`, op: "rpc", payload: msg.args, worker: w.name } as any); result = { data: null, error: null }; }
      else if (msg.type === "write") { this.store.world.writes.push({ table: msg.table, op: msg.op, payload: msg.payload, worker: w.name } as any); result = { data: null, error: null }; }
      else return;
    } catch (e) { result = { data: null, error: { message: String(e) } }; }
    if (w.proc.connected) w.proc.send({ type: "reply", id: msg.id, result });
  }

  async stop(name: string): Promise<void> {
    const w = this.workers.get(name);
    if (!w) return;
    this.workers.delete(name);
    await new Promise<void>((r) => { w.proc.once("exit", () => r()); w.proc.kill("SIGKILL"); });
  }

  async stopAll(): Promise<void> { for (const n of [...this.workers.keys()]) await this.stop(n); }

  /** Move every worker's clock (and the clock future workers start on). */
  async setClock(now: number): Promise<void> {
    this.now = now;
    await Promise.all([...this.workers.values()].map((w) => new Promise<void>((r) => { const id = ++this.clockN; w.acks.set(id, r); w.proc.send({ type: "clock", now, id }); })));
  }

  /** The worker's cached trend readings, reason strings and re-test pick for one candidate set (read-only). */
  async introspect(worker: string, ids: readonly string[]): Promise<any> {
    const w = this.workers.get(worker);
    if (!w) throw new Error(`no worker ${worker}`);
    return new Promise((r) => { const id = ++this.clockN; w.acks.set(id, r); w.proc.send({ type: "introspect", ids: [...ids], id }); });
  }

  /** Start a request; resolve once its response AND its impression writes have settled. */
  async get(worker: string, path: string, token: string | null): Promise<Served> {
    const w = this.workers.get(worker);
    if (!w) throw new Error(`no worker ${worker}`);
    const mark = this.store.log.length === 0 ? 0 : this.store.log[this.store.log.length - 1]!.seq;
    const writeMark = this.store.world.writes.length;
    const res = await fetch(`http://127.0.0.1:${w.port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    const body = await res.json() as any;
    if (body.pageWalk && res.headers.get("cache-control") !== "private, no-store") {
      throw new Error("Discovery continuation must stay out of shared and HTTP caches");
    }
    await this.settle(writeMark, worker, res.ok);
    const reads: Record<string, number> = {};
    for (const q of this.store.log) if (q.seq > mark && q.tag === worker) reads[q.table] = (reads[q.table] ?? 0) + 1;
    const rows = ((body.places ?? []) as any[]).map((p) => ({ id: String(p.id), recommendationId: typeof p.recommendationId === "string" ? p.recommendationId : null }));
    const served = new Set(rows.map((r) => r.recommendationId).filter((x): x is string => x !== null));
    const impressions = this.store.world.writes.slice(writeMark)
      .filter((x: any) => x.worker === worker && x.table === "rank_events" && x.op === "insert" && Array.isArray(x.payload))
      .flatMap((x) => x.payload as any[]).filter((r) => r.outcome === "impression" && served.has(r.recommendation_id))
      .map((r) => ({ item_id: r.item_id, position: r.position, recommendation_id: r.recommendation_id ?? null, session_id: r.session_id ?? null, rediscoveryRetest: typeof r.features?.rediscoveryRetest === "number" ? r.features.rediscoveryRetest : null }))
      .sort((a, b) => a.position - b.position);
    return { worker, status: res.status, body, rows, reads, impressions };
  }

  /** Wait for this worker's serve-request RPC (the last write of a served page), then a quiet period. */
  private async settle(writeMark: number, worker: string, expectServe: boolean): Promise<void> {
    const t0 = performance.now();
    const hasRpc = () => this.store.world.writes.slice(writeMark).some((x: any) => x.worker === worker && x.table === "rpc:record_discovery_serve_request");
    while (expectServe && !hasRpc() && performance.now() - t0 < 5_000) await new Promise((r) => setTimeout(r, 10));
    if (expectServe && !hasRpc()) throw new Error(`${worker} never recorded the page it served`);
    let n = -1;
    while (n !== this.store.world.writes.length) { n = this.store.world.writes.length; await new Promise((r) => setTimeout(r, 60)); }
  }
}

/**
 * trendWorkerChild — one Discovery API WORKER for the trend-correction lab:
 * the real `routes/discovery.ts` router, its real in-process caches (Cache A,
 * Cache B, the momentum/trend cache), listening on an ephemeral loopback port.
 *
 * Its database is the PARENT's single controlled store (helpers/
 * trendControlledStore.ts), reached over IPC: every supabase-js call this
 * process makes is serialised (table, builder calls, terminal) and run there.
 * So two workers, or a worker and its restarted successor, share one set of
 * facts and nothing else — exactly the deployment shape the question asks
 * about. Synthetic data only; Overpass and Nominatim are blocked.
 *
 * The parent controls the clock (Date.now is pinned and moved by message) and
 * the random ids (randomUUID is a per-worker counter), so the same inputs give
 * the same bytes before and after a fix.
 */
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";

const require = createRequire(import.meta.url);
const WORKER = process.env["TREND_LAB_WORKER"] ?? "w";
let now = Number(process.env["TREND_LAB_NOW"] ?? Date.parse("2026-09-27T12:03:17Z"));
Date.now = () => now;

// Deterministic ids: `randomUUID` from node:crypto, as every minting site imports it.
let uuidN = 0;
const cryptoCjs = require("node:crypto");
cryptoCjs.randomUUID = () => {
  uuidN += 1;
  const hex = (WORKER.split("").map((c) => c.charCodeAt(0).toString(16)).join("") + "00000000").slice(0, 8);
  return `${hex}-0000-4000-8000-${uuidN.toString(16).padStart(12, "0")}`;
};
syncBuiltinESMExports();

// ── IPC client ───────────────────────────────────────────────────────────────
let callN = 0;
const pending = new Map<number, (v: any) => void>();
function ipc(msg: Record<string, unknown>): Promise<any> {
  const id = ++callN;
  return new Promise((res) => { pending.set(id, res); process.send!({ ...msg, id }); });
}

function ipcClient(): any {
  return {
    auth: { getUser: (token: string) => ipc({ type: "getUser", token }) },
    rpc: (fn: string, args: unknown) => ipc({ type: "rpc", fn, args }),
    from(table: string) {
      const ops: Array<{ m: string; a: unknown[] }> = [];
      let write: { op: string; payload: unknown } | null = null;
      const b: any = new Proxy({}, {
        get(_o, prop: string | symbol) {
          if (typeof prop === "symbol") return undefined;
          if (prop === "then") return (res: any, rej: any) => (write ? ipc({ type: "write", table, ...write }).then(() => ({ data: null, error: null, count: null })) : ipc({ type: "query", table, ops, terminal: "then" })).then(res, rej);
          if (prop === "maybeSingle" || prop === "single") return () => (write ? Promise.resolve({ data: null, error: null }) : ipc({ type: "query", table, ops, terminal: prop }));
          if (prop === "insert" || prop === "upsert" || prop === "update" || prop === "delete") return (p?: unknown) => { write = { op: prop, payload: p ?? null }; return b; };
          return (...a: unknown[]) => { ops.push({ m: prop, a: a.map((x) => (x === undefined ? null : x)) }); return b; };
        },
      });
      return b;
    },
  };
}

/** lib/discoveryPde.ts deriveCandidateKey, verbatim (module-private there): the momentum cache key GET /discovery uses. */
function candidateKey(city: string | null, ids: readonly string[]): string {
  let h = 2166136261;
  for (const id of [...ids].sort()) {
    for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= 0x1f; h = Math.imul(h, 16777619);
  }
  return `${city ?? ""}:${ids.length}:${(h >>> 0).toString(16)}`;
}

/** READ-ONLY look at this worker's momentum/trend cache for one candidate set: never queries, never writes. */
async function introspect(ids: string[]): Promise<unknown> {
  const m = await import("../../lib/discoveryLocalMomentum.js");
  const r = await import("../../lib/discoveryTrendRediscovery.js");
  const t = await import("../../lib/discoveryTrendState.js");
  const key = candidateKey("miami", ids);
  const states = m.readLocalTrendStates(key, now);
  const pool = m.readRetestReadings(key, now);
  const describe = (x: any) => ({ state: x.state, lifecycle: x.lifecycle ?? null, driver: x.driver ?? null, reason: t.trendReasonFor(x.state)?.text ?? null, reasonCode: t.trendReasonFor(x.state)?.code ?? null, computedAt: x.provenance?.computedAt ?? null });
  return {
    key,
    states: Object.fromEntries(Object.keys(states).sort().map((k) => [k, describe((states as any)[k])])),
    retestPool: Object.keys(pool).sort().filter((k) => r.isRetestCandidate((pool as any)[k])),
    pick: r.pickRetest(ids, pool, now),
  };
}

process.on("message", (msg: any) => {
  if (msg?.type === "reply") { const r = pending.get(msg.id); pending.delete(msg.id); r?.(msg.result); return; }
  if (msg?.type === "clock") { now = msg.now; process.send!({ type: "ack", id: msg.id }); return; }
  if (msg?.type === "introspect") { void introspect(msg.ids).then((result) => process.send!({ type: "ack", id: msg.id, result })); return; }
  if (msg?.type === "exit") process.exit(0);
});

async function main(): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    const s = String(typeof url === "string" ? url : (url as URL).href ?? "");
    if (s.includes("overpass-api.de")) return new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { "content-type": "application/json" } });
    if (s.includes("nominatim.openstreetmap.org")) throw new Error("Network blocked in test environment");
    return realFetch(url, init);
  }) as typeof globalThis.fetch;

  const express = (await import("express")).default;
  const pino = (await import("pino")).default;
  const route = await import("../../routes/discovery.js");
  const { _setTestServiceClient } = await import("../../lib/supabase.js");
  const { _setTestClient } = await import("../../lib/http.js");
  const c = ipcClient();
  _setTestServiceClient(c);
  _setTestClient(c, true);
  const init = JSON.parse(process.env["TREND_LAB_CACHE_A"] ?? "{}") as Record<string, unknown[]>;
  for (const [k, places] of Object.entries(init)) route._injectTestCacheEntry(k, places as any);

  const server = createServer(express()
    .use((req: any, _res: any, next: any) => { req.log = pino({ level: "silent" }); next(); })
    .use(route.default));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.send!({ type: "ready", port: (server.address() as any).port });
}

void main();

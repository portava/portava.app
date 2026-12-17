/**
 * trendControlledStore — ONE controlled store for the Discovery trend-correction
 * lab (work/REPORT.md). Synthetic data only; no network, no real project.
 *
 * WHY NOT fakeDiscoveryWorld ALONE. That fake applies eq/neq/in/not/is/or/like
 * and deliberately ignores order, range, gte/lte and limit-after-order. The
 * questions here turn on exactly those: which review row is NEWEST
 * (`order(created_at desc).limit(1)`), which `rank_events` rows a paged,
 * windowed read returns, and what happens to ties at a page boundary. So the
 * tables in ACCURATE get a builder that applies every filter, a stable
 * multi-key order (ties keep insertion = "physical" order) and range/limit.
 * Every other table is the shared fake, unchanged, so the serve path reads what
 * the existing Discovery suites read.
 *
 * WHAT IT ADDS:
 *   - a read log: every terminal read (table, the builder calls, the caller tag)
 *     in order — the request/query counts in the report are taken from it;
 *   - gates: hold a matching read until the test releases it (a refresh "in
 *     flight"), or fail it (an outage);
 *   - a serialisable query form, so worker processes can share this ONE store
 *     over IPC (helpers/trendWorkerChild.ts).
 */
import { newWorld, worldClient, type WorldState } from "./fakeDiscoveryWorld.js";

export interface QueryOp { m: string; a: unknown[] }
export interface QueryRecord { seq: number; table: string; ops: QueryOp[]; terminal: string; tag: string; failed: boolean }

/** Tables whose reads apply EVERY filter, order and range. */
export const ACCURATE = new Set(["rank_events", "trend_integrity_reviews", "protected_zones", "place_momentum", "area_momentum"]);

interface Gate {
  match: (q: { table: string; ops: QueryOp[]; tag: string }) => boolean;
  /** "hold": wait for release(), then read; "answered": read NOW, deliver at release() (a late success); "fail": resolve { data: null, error }. */
  kind: "hold" | "answered" | "fail";
  remaining: number;
  release?: () => void;
  released: Promise<void>;
  hit: Promise<void>;
  onHit?: () => void;
}

export interface ControlledStore {
  world: WorldState;
  log: QueryRecord[];
  /** Hold the next `times` reads matching `match` until the returned release() is called. */
  hold(match: Gate["match"], times?: number): { release: () => void; hit: Promise<void> };
  /** Answer the next `times` matching reads from the store AS IT IS NOW, but deliver the answer only at release(): a response that arrives after the facts changed. */
  holdAnswered(match: Gate["match"], times?: number): { release: () => void; hit: Promise<void> };
  /** Fail the next `times` reads matching `match` (an outage that resolves, as supabase-js does). */
  fail(match: Gate["match"], times?: number): void;
  /** Run one serialised query (used in-process and by the IPC server). */
  run(table: string, ops: QueryOp[], terminal: string, tag: string): Promise<any>;
  /** An in-process client whose reads carry `tag` in the log. */
  client(tag: string): any;
  countSince(mark: number, pred?: (q: QueryRecord) => boolean): number;
}

function cmp(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;   // NULLS LAST, as PostgREST's default for asc
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Execute ops over rows with full semantics (the ACCURATE tables). */
function accurate(rowsIn: any[], ops: QueryOp[], terminal: string): { data: any; error: any; count: number | null } {
  let rows = rowsIn.map((r, i) => ({ r, i }));
  const orders: Array<{ c: string; asc: boolean }> = [];
  let range: [number, number] | null = null; let limitN: number | null = null; let count = false;
  for (const { m, a } of ops) {
    const [c, v, w] = a as [string, any, any];
    switch (m) {
      case "select": if (w === undefined && v && typeof v === "object" && (v as any).count) count = true; break;
      case "eq": rows = rows.filter(({ r }) => r[c] === v); break;
      case "neq": rows = rows.filter(({ r }) => r[c] !== v && r[c] !== null && r[c] !== undefined); break;
      case "in": { const s = new Set(v as unknown[]); rows = rows.filter(({ r }) => s.has(r[c])); break; }
      case "gte": rows = rows.filter(({ r }) => r[c] != null && cmp(r[c], v) >= 0); break;
      case "gt": rows = rows.filter(({ r }) => r[c] != null && cmp(r[c], v) > 0); break;
      case "lte": rows = rows.filter(({ r }) => r[c] != null && cmp(r[c], v) <= 0); break;
      case "lt": rows = rows.filter(({ r }) => r[c] != null && cmp(r[c], v) < 0); break;
      case "is": rows = rows.filter(({ r }) => (v === null ? r[c] == null : r[c] === v)); break;
      case "not": {
        const op = v as string;
        if (op === "eq") rows = rows.filter(({ r }) => r[c] != null && r[c] !== w);
        else if (op === "is") rows = rows.filter(({ r }) => (w === null ? r[c] != null : r[c] !== w));
        else if (op === "in") { const s = new Set(String(w).replace(/^\(|\)$/g, "").split(",").map((x) => x.trim().replace(/^"|"$/g, ""))); rows = rows.filter(({ r }) => !s.has(String(r[c]))); }
        break;
      }
      case "order": orders.push({ c, asc: (v as any)?.ascending !== false }); break;
      case "range": range = [c as unknown as number, v as number]; break;
      case "limit": limitN = c as unknown as number; break;
      default: break;
    }
  }
  if (orders.length > 0) {
    rows = [...rows].sort((p, q) => {
      for (const o of orders) { const d = cmp(p.r[o.c], q.r[o.c]); if (d !== 0) return o.asc ? d : -d; }
      return p.i - q.i;   // stable: ties keep insertion ("physical") order
    });
  }
  const total = rows.length;
  let out = rows.map(({ r }) => ({ ...r }));
  if (range) out = out.slice(range[0], range[1] + 1);
  if (limitN !== null) out = out.slice(0, limitN);
  if (terminal === "maybeSingle" || terminal === "single") return { data: out[0] ?? null, error: null, count: null };
  return { data: out, error: null, count: count ? total : out.length };
}

export function newControlledStore(init: { users?: Record<string, string>; tables?: Record<string, any[]> } = {}): ControlledStore {
  const world = newWorld({ users: init.users ?? {}, tables: init.tables ?? {} });
  const fake = worldClient(world);
  const log: QueryRecord[] = [];
  const gates: Gate[] = [];
  let seq = 0;

  function addGate(match: Gate["match"], kind: Gate["kind"], times: number): Gate {
    let release!: () => void; let onHit!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const hit = new Promise<void>((r) => { onHit = r; });
    const g: Gate = { match, kind, remaining: times, release, released, hit, onHit };
    gates.push(g);
    return g;
  }

  async function run(table: string, ops: QueryOp[], terminal: string, tag: string): Promise<any> {
    const rec: QueryRecord = { seq: ++seq, table, ops, terminal, tag, failed: false };
    log.push(rec);
    const g = gates.find((x) => x.remaining > 0 && x.match({ table, ops, tag }));
    if (g) {
      g.remaining -= 1;
      g.onHit?.();
      if (g.kind === "fail") { rec.failed = true; return terminal === "maybeSingle" || terminal === "single" ? { data: null, error: { code: "57014", message: `${table}: canceling statement due to statement timeout` } } : { data: null, error: { code: "57014", message: `${table}: canceling statement due to statement timeout` }, count: null }; }
      if (g.kind === "answered") { const answer = await execute(table, ops, terminal, rec); await g.released; return answer; }
      await g.released;
    }
    return execute(table, ops, terminal, rec);
  }

  async function execute(table: string, ops: QueryOp[], terminal: string, rec: QueryRecord): Promise<any> {
    if (world.errorTables.has(table)) { rec.failed = true; return { data: null, error: { code: "57014", message: `${table} unavailable` }, count: null }; }
    if (ACCURATE.has(table)) {
      if (!(table in world.tables)) return { data: null, error: { code: "42P01", message: `relation "public.${table}" does not exist` }, count: null };
      return accurate(world.tables[table] ?? [], ops, terminal);
    }
    // Everything else: the shared fake, replayed call by call.
    let b: any = fake.from(table);
    for (const { m, a } of ops) b = typeof b[m] === "function" ? b[m](...a) : b;
    if (terminal === "maybeSingle") return b.maybeSingle();
    if (terminal === "single") return b.single();
    return new Promise((res, rej) => b.then(res, rej));
  }

  function client(tag: string): any {
    return {
      auth: fake.auth,
      rpc: async (fn: string, args: unknown) => { world.writes.push({ table: `rpc:${fn}`, op: "rpc", payload: args }); return { data: null, error: null }; },
      from(table: string) {
        const ops: QueryOp[] = [];
        let write: { op: string; payload: unknown } | null = null;
        const b: any = new Proxy({}, {
          get(_o, prop: string | symbol) {
            if (typeof prop === "symbol") return undefined;
            if (prop === "then") {
              return (res: any, rej: any) => (write ? Promise.resolve({ data: null, error: null, count: null }) : run(table, ops, "then", tag)).then(res, rej);
            }
            if (prop === "maybeSingle" || prop === "single") return () => (write ? Promise.resolve({ data: null, error: null }) : run(table, ops, prop, tag));
            if (prop === "insert" || prop === "upsert" || prop === "update" || prop === "delete") {
              return (p?: unknown) => { write = { op: prop, payload: p ?? null }; world.writes.push({ table, op: prop, payload: p ?? null }); return b; };
            }
            return (...a: unknown[]) => { ops.push({ m: prop, a: a.map((x) => (x === undefined ? null : x)) }); return b; };
          },
        });
        return b;
      },
    };
  }

  return {
    world, log,
    hold(match, times = 1) { const g = addGate(match, "hold", times); return { release: g.release!, hit: g.hit }; },
    holdAnswered(match, times = 1) { const g = addGate(match, "answered", times); return { release: g.release!, hit: g.hit }; },
    fail(match, times = 1) { addGate(match, "fail", times); },
    run, client,
    countSince(mark, pred) { return log.filter((q) => q.seq > mark && (!pred || pred(q))).length; },
  };
}

/** Helpers for gate matchers. */
export const readsTable = (t: string) => (q: { table: string }) => q.table === t;
export const readsTableTagged = (t: string, tag: string) => (q: { table: string; tag: string }) => q.table === t && q.tag === tag;

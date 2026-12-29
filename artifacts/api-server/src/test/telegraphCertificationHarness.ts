import {activeMediaAccountRead} from './helpers/mediaAccountReadFixture.js'; import { friendRequestFixture } from "./friendRequestFixture.js";
/**
 * Shared harness for the Telegraph §26/§27 certification suites.
 *
 * NOT A MOCK OF THE THING UNDER TEST. Everything these suites assert about is
 * real: the real `messagingRouter`, the real `canMessage`, the real
 * `isBlockedBetween`, the real `buildCrewCard`, the real event bus. What this
 * file replaces is PostgREST — the data source — so that a race, an unreadable
 * table or a mid-request roster change can be produced deterministically. A
 * suite that only asserted this fake's own behaviour would prove nothing, so
 * every assertion in the suites lands on an output of real code.
 *
 * The fake models the PostgREST builder surface the messaging tree actually
 * uses, including the parts that matter for authorization:
 *
 *   - supabase-js RESOLVES on a database error rather than rejecting, so an
 *     injected error returns `{ data: null, error }` exactly as the real client
 *     would. That is the single most important fidelity property here: it is
 *     the shape that turns dropped `.error` bindings into fail-open
 *     authorization, and a fake that threw instead would make those bugs
 *     untestable.
 *   - `.or()` is really parsed, including the `and(...)` groups the block guard
 *     builds and the `col.gte.<instant>` terms the §14.3 window builds, because
 *     "the filter silently stopped matching" is one of the two failure modes
 *     that resolver documents — and an unparsed term makes the WHOLE group
 *     match nothing, which reads as a correct deny.
 *   - `.maybeSingle()` returns the first row and never raises on multiples;
 *     `.single()` behaves the same. The mutual-block case that made the real
 *     `.maybeSingle()` raise is exercised through `.limit(1)` in the guard
 *     itself, which the fake honours.
 *   - Writes mutate the same store the reads see, so an insert is observable by
 *     a later select in the same request — which is what makes the duplicate
 *     send fixture able to count rows.
 */

import express, { type Express } from "express";
import { createServer, type Server } from "node:http";

export interface InjectedError {
  message: string;
  code?: string;
  /**
   * Restrict the injected error to these operations on that table. Absent
   * means EVERY operation, which is what every existing fixture relies on.
   *
   * Needed because a handler can read a table and then write it for two
   * different decisions, and failing the whole table makes the read deny first
   * — so the write's own guard is never reached and a case that claims to test
   * it asserts nothing. `telegraphChatOutageHonesty.test.ts` says so in its own
   * header: its dismiss case was omitted because "the harness cannot fail one
   * operation on a table without failing the UPDATE beside it". This is that
   * capability. `afterOps` counts operations per table regardless of this, so
   * the two compose.
   */
  ops?: Array<"select" | "insert" | "update" | "upsert" | "delete">;
  /**
   * Inject the error only from the Nth operation on that table onwards
   * (1-based, counted per table across the whole client's life).
   *
   * Needed because several handlers read one table TWICE for two different
   * decisions — the send path reads message_thread_members for the caller's own
   * membership and again for the thread roster — and failing the whole table
   * would make the first read deny, so the second guard would never be reached
   * and a suite would "prove" a refusal that came from somewhere else. Measured:
   * with a whole-table error this suite stayed green after the roster refusal
   * was deliberately deleted from routes/messaging.ts. With afterOps it goes red.
   */
  afterOps?: number;
}

export interface FakeDbOptions {
  /** table → error returned by EVERY operation on that table. */
  errors?: Record<string, InjectedError>;
  /**
   * table → column defaults applied to an inserted row that does not name them.
   *
   * PostgREST returns the row as the DATABASE stored it, defaults applied, and
   * several handlers depend on that. The message-request deduplication is the
   * clearest case: the insert never names `status`, the column defaults to
   * 'pending', and the next request short-circuits on it. A fake without
   * defaults leaves status undefined, the short-circuit never fires, and the
   * anti-flood fixture reports an unbounded flood the real database does not
   * have. Measured — that is exactly what the first run of F-01 reported.
   */
  columnDefaults?: Record<string, Record<string, unknown>>;
  /**
   * Called before each read resolves, with the table name. Lets a fixture
   * mutate the store between two reads inside one handler — the only way to
   * produce "participant removed mid-send" deterministically.
   */
  onRead?: (table: string, store: Record<string, any[]>) => void; /** PostgREST's `db-max-rows` — see `rows()` below. */ maxRows?: number;
}

export interface Observed {
  selects: Array<{ table: string; sel: string }>;
  inserts: Array<{ table: string; rows: any[] }>;
  updates: Array<{ table: string; patch: any }>;
  upserts: Array<{ table: string; rows: any[] }>;
  deletes: Array<{ table: string }>;
  gte: Array<{ table: string; col: string; val: any }>;
  /**
   * Every `or=` group this client was handed, per table. The §14.3 window is
   * now carried this way (`created_at.gte.<bound>,sender_id.eq.<viewer>`), so
   * "the bound is in the QUERY, not in a post-filter pagination walks past" is
   * asserted against THIS rather than against `gte`.
   */
  or: Array<{ table: string; expr: string }>;
}

type Predicate = (row: any) => boolean;

/** PostgREST ordering is typed: UUID/string cursors are not dates. */
function compareValues(a: unknown, b: unknown): number {
  const value = (v: unknown): string | number => {
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(s) && Number.isFinite(Date.parse(s))) return Date.parse(s);
    return s;
  };
  const x = value(a), y = value(b);
  return x === y ? 0 : x < y ? -1 : 1;
}

/** Parse one `col.op.value` term from a PostgREST `.or()` expression. */
function likePredicate(col: string, pattern: string, insensitive: boolean): Predicate {
  const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let escaped = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '\\' && i + 1 < pattern.length) escaped += quote(pattern[++i]!);
    else escaped += char === '%' || char === '*' ? '.*' : char === '_' ? '.' : quote(char);
  }
  const regex = new RegExp(`^${escaped}$`, insensitive ? 'is' : 's');
  return row => row[col] != null && regex.test(String(row[col]));
}

function termPredicate(term: string): Predicate | null {
  const m = term.trim().match(/^([A-Za-z0-9_]+)\.([a-z]+)\.(.*)$/);
  if (!m) return null;
  const [, col, op, raw] = m;
  const val = raw === "null" ? null : raw;
  switch (op) {
    case "like": return likePredicate(col, raw, false);
    case "ilike": return likePredicate(col, raw, true);
    case "eq":
      return (r) => String(r[col]) === String(val);
    case "neq":
      return (r) => String(r[col]) !== String(val);
    case "is":
      return (r) => (val === null ? r[col] == null : r[col] === val);
    // The §14.3 window's comparison arms. `applyHistoryWindow` now sends the
    // bound as `created_at.gte.<iso>` INSIDE an `or()` group (beside
    // `sender_id.eq.<viewer>`, Q6's own-message exception), and without these
    // arms the term parsed as null — so the whole `or()` matched NOTHING and
    // the window half of the clause silently vanished. Compared as INSTANTS,
    // the same way this fake's top-level `.gte`/`.lte` already compare them, so
    // the two spellings of the boundary instant agree here as they do in
    // `withinWindow`.
    case "gte":
      return (r) => compareValues(r?.[col], val) >= 0;
    case "gt":
      return (r) => compareValues(r?.[col], val) > 0;
    case "lte":
      return (r) => compareValues(r?.[col], val) <= 0;
    case "lt":
      return (r) => compareValues(r?.[col], val) < 0;
    case "in": {
      // `col.in.("a","b")` — the shape lib/mediaAccess builds to ask whether a
      // message carries one of an object's URL spellings. Without this arm the
      // term parsed as null, the whole `or()` matched NOTHING, and that branch
      // was untestable through this harness: every case came back "denied",
      // which is the same answer a correct deny gives.
      const quoted = raw.match(/"((?:[^"\\]|\\.)*)"/g);
      const vals = quoted
        ? quoted.map((q) => q.slice(1, -1).replace(/\\"/g, '"'))
        : raw.replace(/^\(|\)$/g, "").split(",").map((v) => v.trim());
      return (r) => vals.includes(String(r[col]));
    }
    default:
      return null;
  }
}

/**
 * Parse a PostgREST `.or()` expression into a predicate.
 *
 * Handles the two shapes this tree builds: a flat comma-separated list of
 * terms, and a comma-separated list of `and(term,term)` groups. Anything it
 * cannot parse matches NOTHING, which is the conservative direction: an
 * unparsed block filter must not silently match every row and make a block
 * guard look like it fired when it did not.
 */
function orPredicate(expr: string): Predicate {
  const groups: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of expr) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      groups.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) groups.push(cur);

  const preds: Predicate[] = [];
  for (const g of groups) {
    const trimmed = g.trim();
    const andMatch = trimmed.match(/^and\((.*)\)$/s);
    if (andMatch) {
      const inner = andMatch[1].split(",").map(termPredicate);
      if (inner.some((p) => p === null)) continue;
      const parts = inner as Predicate[];
      preds.push((r) => parts.every((p) => p(r)));
    } else {
      const p = termPredicate(trimmed);
      if (p) preds.push(p);
    }
  }
  if (preds.length === 0) return () => false;
  return (r) => preds.some((p) => p(r));
}

export interface FakeClient {
  from(table: string): any;
  rpc(name: string, args?: any): Promise<{ data: any; error: any }>;
  auth: { getUser(token: string): Promise<{ data: { user: { id: string } } | { user: null }; error: any }> };
  _store: Record<string, any[]>;
  _observed: Observed;
}

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  const n = idCounter.toString(16).padStart(12, "0");
  return `ffffffff-0000-4000-8000-${n}`;
}

/** Reset the synthetic id sequence so a suite's ids are stable run to run. */
export function resetFakeIds(): void {
  idCounter = 0;
}

/** The PostgREST operations the fake distinguishes. */
type Mode = "select" | "insert" | "update" | "upsert" | "delete";

export function makeFakeClient(
  seed: Record<string, any[]>,
  opts: FakeDbOptions = {},
): FakeClient {
  const store: Record<string, any[]> = {};
  for (const [k, v] of Object.entries(seed)) store[k] = v.map((r) => k === 'places'
    ? { moderation_status: 'visible', merged_into_place_id: null, ...r } : { ...r });

  const observed: Observed = {
    selects: [],
    inserts: [],
    updates: [],
    upserts: [],
    deletes: [],
    gte: [],
    or: [],
  };

  const opCounts: Record<string, number> = {};

  function injected(table: string, mode: Mode): InjectedError | null {
    const e = opts.errors?.[table];
    if (!e) return null;
    if (e.ops !== undefined && !e.ops.includes(mode)) return null;
    if (e.afterOps === undefined) return e;
    return (opCounts[table] ?? 0) >= e.afterOps ? e : null;
  }

  function from(table: string): any {
    const filters: Predicate[] = [];
    let _limit: number | null = null;
    let _range: { from: number; to: number } | null = null;
    const _orders: Array<{ col: string; asc: boolean }> = [];
    let _head = false;
    let _countRequested = false;
    let _matched = 0;
    let mode: Mode = "select";
    let pendingRows: any[] = [];
    let pendingPatch: any = null;

    /*
     * `opts.maxRows` is PostgREST's `db-max-rows`: the most rows ONE select may
     * return, whatever `.limit()` or `.range()` asked for, with no error and no
     * flag. Supabase ships 1000. Absent means no cap, which is what every fixture
     * written before the option relies on. It exists because "a read that
     * silently stops at 1000 rows" cannot be shown red against a fake that
     * returns everything: the inbox read pulled every message of every thread
     * with no limit, and on an uncapped fake that read is complete by
     * construction. A `{ count: 'exact' }` count is NOT capped — the real server
     * counts every matching row — so a count stays the honest way to size a set
     * the data cannot carry.
     */
    const rows = (): any[] => {
      opts.onRead?.(table, store);
      let out = (store[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (_orders.length) {
        out = [...out].sort((a, b) => {
          for (const { col, asc } of _orders) {
            const difference = compareValues(a?.[col], b?.[col]);
            if (difference) return asc ? difference : -difference;
          }
          return 0;
        });
      }
      _matched = out.length;
      if (_range !== null) out = out.slice(_range.from, _range.to + 1);
      if (_limit !== null) out = out.slice(0, _limit);
      if (opts.maxRows !== undefined) out = out.slice(0, opts.maxRows);
      return out;
    };

    /** Apply the pending write and return the affected rows. */
    const applyWrite = (): any[] => {
      store[table] = store[table] ?? [];
      if (mode === "insert" || mode === "upsert") {
        const written: any[] = [];
        const defaults = opts.columnDefaults?.[table] ?? {};
        for (const r of pendingRows) {
          const row = { id: r.id ?? nextId(), ...defaults, ...r };
          if (mode === "upsert") {
            const idx = store[table].findIndex(
              (e) =>
                (e.thread_id !== undefined && e.thread_id === row.thread_id && e.user_id === row.user_id) ||
                (row.id !== undefined && e.id === row.id),
            );
            if (idx >= 0) {
              store[table][idx] = { ...store[table][idx], ...row };
              written.push(store[table][idx]);
              continue;
            }
          }
          store[table].push(row);
          written.push(row);
        }
        return written;
      }
      if (mode === "update") {
        const target = (store[table] ?? []).filter((r) => filters.every((f) => f(r)));
        for (const r of target) Object.assign(r, pendingPatch);
        return target;
      }
      // delete
      const doomed = (store[table] ?? []).filter((r) => filters.every((f) => f(r)));
      store[table] = (store[table] ?? []).filter((r) => !doomed.includes(r));
      return doomed;
    };

    const settle = (): { data: any; error: any; count: number | null } => {
      const err = injected(table, mode);
      opCounts[table] = (opCounts[table] ?? 0) + 1;
      if (err) return { data: null, error: err, count: null };
      if (mode === "select") {
        const out = rows();
        // `{ count: 'exact' }` counts every MATCHING row, as PostgREST does —
        // not the page the data carries.
        return { data: _head ? null : out, error: null, count: _countRequested ? _matched : out.length };
      }
      const written = applyWrite();
      return { data: written, error: null, count: written.length };
    };

    const target: any = {
      select(sel?: string, o?: any) {
        if (mode === "select") observed.selects.push({ table, sel: sel ?? "" });
        if (o?.head) _head = true;
        if (o?.count) _countRequested = true;
        return proxy;
      },
      insert(r: any) {
        mode = "insert";
        pendingRows = Array.isArray(r) ? r : [r];
        observed.inserts.push({ table, rows: pendingRows });
        return proxy;
      },
      upsert(r: any) {
        mode = "upsert";
        pendingRows = Array.isArray(r) ? r : [r];
        observed.upserts.push({ table, rows: pendingRows });
        return proxy;
      },
      update(patch: any) {
        mode = "update";
        pendingPatch = patch;
        observed.updates.push({ table, patch });
        return proxy;
      },
      delete() {
        mode = "delete";
        observed.deletes.push({ table });
        return proxy;
      },
      eq(col: string, val: any) { filters.push((r) => String(r?.[col]) === String(val)); return proxy; },
      neq(col: string, val: any) { filters.push((r) => String(r?.[col]) !== String(val)); return proxy; },
      in(col: string, vals: any[]) {
        const set = (vals ?? []).map(String);
        filters.push((r) => set.includes(String(r?.[col])));
        return proxy;
      },
      is(col: string, val: any) {
        filters.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
        return proxy;
      },
      not(col: string, op: string, val: any) {
        if (op === "is") filters.push((r) => (val === null ? r?.[col] != null : r?.[col] !== val));
        return proxy;
      },
      or(expr: string) { observed.or.push({ table, expr }); filters.push(orPredicate(expr)); return proxy; },
      like(col: string, pattern: string) { filters.push(likePredicate(col, pattern, false)); return proxy; },
      ilike(col: string, pattern: string) { filters.push(likePredicate(col, pattern, true)); return proxy; },
      lt(col: string, val: any) { filters.push((r) => Date.parse(r?.[col]) < Date.parse(val)); return proxy; },
      lte(col: string, val: any) { filters.push((r) => Date.parse(r?.[col]) <= Date.parse(val)); return proxy; },
      gt(col: string, val: any) { filters.push((r) => Date.parse(r?.[col]) > Date.parse(val)); return proxy; },
      gte(col: string, val: any) {
        observed.gte.push({ table, col, val });
        filters.push((r) => Date.parse(r?.[col]) >= Date.parse(val));
        return proxy;
      },
      order(col: string, o?: any) { _orders.push({ col, asc: o?.ascending !== false }); return proxy; },
      limit(n: number) { _limit = n; return proxy; },
      range(from: number, to: number) { _range = { from, to }; return proxy; },
      maybeSingle() {
        const s = settle();
        return Promise.resolve({ data: s.error ? null : (Array.isArray(s.data) ? s.data[0] ?? null : s.data), error: s.error });
      },
      single() {
        const s = settle();
        return Promise.resolve({ data: s.error ? null : (Array.isArray(s.data) ? s.data[0] ?? null : s.data), error: s.error });
      },
      then(resolve: (v: any) => void, reject?: (e: any) => void) {
        return Promise.resolve(settle()).then(resolve, reject);
      },
    };

    // Any builder method this fake does not model keeps the chain alive rather
    // than throwing. A TypeError inside a route would be reported as a 500 and
    // read as "the guard refused", which is the one wrong conclusion a suite
    // about refusals must not be able to draw.
    const proxy: any = new Proxy(target, {
      get(t, prop) {
        if (prop in t) return t[prop as string];
        if (prop === "catch" || prop === "finally") return undefined;
        return () => proxy;
      },
    });
    return proxy;
  }

  return {
    from,
    // The notification guarded insert, the confirmation of a meetup time (4470) and the decision about a Buddy (4485) are modelled as
    // absent (the store before those proposals); account media reads get the explicit active premise.
    rpc: async (name: string, args: any) => (name === "notification_insert_unless_duplicate" || name === "confirm_meetup_time" || name === "rab_decide_application"
      ? { data: null, error: { code: "PGRST202", message: `this double models the store before ${name}` } }
      : name === "friend_request_decide" ? friendRequestFixture(store)(name, args) : activeMediaAccountRead(name, args)),
    auth: {
      // The bearer token IS the user id, so one app serves every caller.
      getUser: async (token: string) =>
        token
          ? { data: { user: { id: token } }, error: null }
          : { data: { user: null }, error: { message: "no token" } },
    },
    _store: store,
    _observed: observed,
  } as FakeClient;
}

// ── HTTP harness ──────────────────────────────────────────────────────────────

export interface RouterHarness {
  base: string;
  server: Server;
  close(): Promise<void>;
}

export async function startRouter(router: express.Router): Promise<RouterHarness> {
  const app: Express = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { error() {}, warn() {}, info() {}, debug() {} };
    next();
  });
  app.use("/api", router);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  return {
    base: `http://127.0.0.1:${addr.port}/api`,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface HttpResult {
  status: number;
  body: any;
}

export async function call(
  base: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  asUser: string,
  body?: any,
): Promise<HttpResult> {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${asUser}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: r.status, body: parsed };
}

import { SHARED_AUTHOR_SELECT } from '../sharedPostSource.js'; import { ACCOUNT_STATE_GATE_SELECT } from '../../lib/accountStateGate.js'; import { wrapperOf } from '../../lib/supabase.js';
/**
 * Read coalescing for a batch of §5 share resolutions — census-telegraph T448 /
 * T359 / T445 (lane w-tg-cardtruth, 2026-10-14): "batch the re-resolution, no
 * N+1".
 *
 * WHY A CLIENT WRAPPER AND NOT A SECOND SET OF LOADERS
 * ====================================================
 * Every §5 loader in `services/telegraph/shareables.ts` opens with the same
 * read — one row of its source table by id — and most follow it with
 * pair lookups (`blocks` either way, `event_attendees`, `meetup_invites`,
 * `trip_members`). Resolving fifty shared cards one loader at a time is fifty
 * primary reads and up to a hundred block reads. Writing batched twins of those
 * loaders would put a SECOND copy of each family's privacy rule beside the
 * first, and the two would drift — the exact failure §5's single registry
 * exists to prevent.
 *
 * So the loaders stay the only policy, and this wrapper changes only HOW their
 * reads reach the database. Every chain a loader builds is RECORDED; when it is
 * awaited, one of three things happens:
 *
 *   1. `.select(cols).eq("id", v).maybeSingle()`  — coalesced with every other
 *      such read of the same table and columns issued in the same turn of the
 *      event loop into ONE `.in("id", [...])` query.
 *   2. `.select(cols).eq(a, x).eq(b, y)` ending `.maybeSingle()` or `.limit(1)`
 *      — coalesced per (table, cols, a, b) into ONE `.in(a, xs).in(b, ys)`
 *      query and answered per pair.
 *   3. anything else — REPLAYED on the real client exactly as written.
 *
 * Semantics are kept, including the failure ones: a batch that errors answers
 * EVERY caller in it with that error (so each loader takes its own
 * fail-closed `unknown` branch); `.maybeSingle()` over more than one matching
 * row answers an error, as PostgREST does; a column the batch had to add to
 * match rows back is stripped from what the caller receives. Simple column lists and the three exact reads of an account with its restrictions (`accountColumns`) are coalesced, the one for a list of owners included. Other embedded resources and `*` are replayed.
 */

type Call = readonly [method: string, args: readonly unknown[]];

type Answer = { data: unknown; error: unknown; count: number | null };

interface Waiter {
  resolve: (a: Answer) => void;
}

/** Counts, so a test can prove the batching instead of trusting it. */
export interface CoalescingStats {
  /** Queries actually issued to the real client (batched + replayed). */
  issued: number;
  /** Reads that were answered from a batched query. */
  coalesced: number;
}

const SIMPLE_COLUMNS = /^\s*[a-z_][a-z0-9_]*(\s*,\s*[a-z_][a-z0-9_]*)*\s*$/i;
const ID_CHUNK = 100;
/** A pair batch whose cross product could exceed PostgREST's row cap is not coalesced. */
const PAIR_PRODUCT_MAX = 900;

function columnsOf(cols: string): string[] {
  return accountColumns(cols) ?? cols.split(",").map((c) => c.trim()).filter((c) => c.length > 0);
}

function withColumns(cols: string, extra: string[]): string {
  const have = columnsOf(cols);
  const add = extra.filter((c) => !have.includes(c));
  return accountColumns(cols) ? [...add, cols].join(", ") : [...have, ...add].join(", ");
}

function projectRow(row: unknown, cols: string[]): unknown {
  if (!row || typeof row !== "object") return row;
  const out: Record<string, unknown> = {};
  for (const c of cols) out[c] = (row as Record<string, unknown>)[c];
  return out;
}

const key = (v: unknown) => String(v);

/**
 * The shapes this wrapper coalesces. Exported so the test can pin that a chain
 * it does NOT recognise is replayed rather than mis-batched.
 */
export function coalescableShape(
  calls: readonly Call[],
):
  | { kind: "id"; cols: string; id: unknown }
  | { kind: "checked_ids" | "account_ids"; cols: string; ids: string[] }
  | { kind: "pair"; cols: string; a: string; x: unknown; b: string; y: unknown; terminal: "maybeSingle" | "limit1" }
  | null {
  // Whether the accounts of some owners close what they published (lib/contentOwnerAccounts.ts): each card asks for its own.
  if (calls.length === 2) return accountIds(calls[0], calls[1]);
  if (calls.length < 3) return null;
  const [first, ...rest] = calls;
  // Canonical moderation readers require an exact count to detect truncation.
  // Coalesce this precise bounded shape without caching an authorization answer.
  if (calls.length === 3 && first[0] === 'select' && typeof first[1][0] === 'string'
      && SIMPLE_COLUMNS.test(first[1][0]) && first[1].length === 2
      && JSON.stringify(first[1][1]) === '{"count":"exact"}'
      && rest[0][0] === 'in' && rest[0][1].length === 2 && rest[0][1][0] === 'id' && Array.isArray(rest[0][1][1])) {
    const ids = rest[0][1][1];
    if (ids.length > 0 && ids.length <= ID_CHUNK && ids.every(id => typeof id === 'string')
        && new Set(ids).size === ids.length && rest[1][0] === 'limit' && rest[1][1].length === 1 && rest[1][1][0] === ids.length + 1) {
      return { kind: 'checked_ids', cols: first[1][0], ids };
    }
  }
  if (first[0] !== "select" || first[1].length !== 1 || typeof first[1][0] !== "string") return null;
  const cols = first[1][0] as string;
  if (!SIMPLE_COLUMNS.test(cols) && !accountColumns(cols)) return null;
  const last = rest[rest.length - 1];
  const terminal =
    last[0] === "maybeSingle" && last[1].length === 0 ? "maybeSingle"
    : last[0] === "limit" && last[1].length === 1 && last[1][0] === 1 ? "limit1"
    : null;
  if (!terminal) return null;
  const filters = rest.slice(0, -1);
  if (!filters.every((f) => f[0] === "eq" && f[1].length === 2 && typeof f[1][0] === "string")) return null;
  if (filters.some((f) => f[1][1] === null || f[1][1] === undefined || typeof f[1][1] === "object")) return null;
  if (filters.length === 1 && terminal === "maybeSingle" && filters[0][1][0] === "id") {
    return { kind: "id", cols, id: filters[0][1][1] };
  }
  if (filters.length === 2 && filters[0][1][0] !== filters[1][1][0]) {
    return {
      kind: "pair",
      cols,
      a: filters[0][1][0] as string,
      x: filters[0][1][1],
      b: filters[1][1][0] as string,
      y: filters[1][1][1],
      terminal,
    };
  }
  return null;
}

/**
 * Wrap `real` so the reads issued through it in one turn of the event loop are
 * coalesced. Every other property (`rpc`, `auth`, …) passes straight through.
 */
export function coalescingClient<C extends object>(real: C, stats: CoalescingStats = { issued: 0, coalesced: 0 }): C {
  const realFrom = (real as unknown as { from: (t: string) => any }).from.bind(real);

  type IdGroup = { table: string; cols: string; byId: Map<string, Waiter[]> };
  type PairReq = { x: unknown; y: unknown; terminal: "maybeSingle" | "limit1"; waiter: Waiter };
  type PairGroup = { table: string; cols: string; a: string; b: string; reqs: PairReq[] };
  const idGroups = new Map<string, IdGroup>();
  const pairGroups = new Map<string, PairGroup>();
  const postMediaGroups = new Map<string, IdGroup>();
  type CheckedGroup = { table: string; cols: string; reqs: Array<{ ids: string[]; waiter: Waiter }> };
  const checkedGroups = new Map<string, CheckedGroup>();
  let scheduled = false;

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    // A macrotask, not a microtask: a loader's chain can take a different number
    // of promise hops to reach its first read than its neighbour's, and every
    // microtask must drain before the batch is cut or the slower one misses it.
    setImmediate(() => {
      scheduled = false;
      void flush();
    });
  };

  async function flushIdGroup(g: IdGroup): Promise<void> {
    const want = columnsOf(g.cols);
    const ids = [...g.byId.keys()];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const part = ids.slice(i, i + ID_CHUNK);
      let answer: { data: unknown; error: unknown };
      try {
        stats.issued += 1;
        answer = await realFrom(g.table).select(withColumns(g.cols, ["id"])).in("id", part);
      } catch (err) {
        answer = { data: null, error: err ?? { message: "coalesced read threw" } };
      }
      if (!answer.error && !Array.isArray(answer.data)) answer = { data: null, error: { message: "coalesced read answered something other than a row list" } }; // as in flushPairGroup: it is not "no such row", which for an account is "nothing against it"
      const rows = Array.isArray(answer.data) ? (answer.data as Array<Record<string, unknown>>) : [];
      for (const id of part) {
        const waiters = g.byId.get(id) ?? [];
        if (answer.error) {
          for (const w of waiters) w.resolve({ data: null, error: answer.error, count: null });
          continue;
        }
        const hits = rows.filter((r) => key(r.id) === id);
        for (const w of waiters) {
          stats.coalesced += 1;
          w.resolve(
            hits.length > 1
              ? { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" }, count: null }
              : { data: hits.length === 1 ? projectRow(hits[0], want) : null, error: null, count: null },
          );
        }
      }
    }
  }

  async function flushPairGroup(g: PairGroup): Promise<void> {
    const want = columnsOf(g.cols);
    const xs = [...new Set(g.reqs.map((r) => key(r.x)))];
    const ys = [...new Set(g.reqs.map((r) => key(r.y)))];
    if (xs.length * ys.length > PAIR_PRODUCT_MAX) {
      // Too wide for one answer under the row cap. A page asks one person against many, in both directions, so each
      // request goes with the others of its more frequent side: one person times many, a part for each direction.
      const count = (side: "x" | "y") => g.reqs.reduce((n, r) => n.set(key(r[side]), (n.get(key(r[side])) ?? 0) + 1), new Map<string, number>());
      const byX = count("x"), byY = count("y"), parts = new Map<string, PairGroup["reqs"]>();
      for (const r of g.reqs) {
        const part = byX.get(key(r.x))! >= byY.get(key(r.y))! ? `x:${key(r.x)}` : `y:${key(r.y)}`;
        parts.set(part, [...(parts.get(part) ?? []), r]);
      }
      const batches = [...parts.values()].flatMap((reqs) => Array.from({ length: Math.ceil(reqs.length / ID_CHUNK) }, (_, i) => reqs.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK)));
      await Promise.all(batches.map((reqs) => flushPairGroup({ ...g, reqs })));
      return;
    }
    let answer: { data: unknown; error: unknown };
    try {
      stats.issued += 1;
      answer = await realFrom(g.table).select(withColumns(g.cols, [g.a, g.b])).in(g.a, xs).in(g.b, ys);
    } catch (err) {
      answer = { data: null, error: err ?? { message: "coalesced read threw" } };
    }
    if (!answer.error && !Array.isArray(answer.data)) answer = { data: null, error: { message: "coalesced read answered something other than a row list" } }; const rows = Array.isArray(answer.data) ? (answer.data as Array<Record<string, unknown>>) : []; // census-telegraph T220: a batch with no row list fails EVERY caller, as an error does — `[]` read as "no row", which for `blocks` is "not blocked"
    for (const r of g.reqs) {
      if (answer.error) {
        r.waiter.resolve({ data: null, error: answer.error, count: null });
        continue;
      }
      stats.coalesced += 1;
      const hits = rows.filter((row) => key(row[g.a]) === key(r.x) && key(row[g.b]) === key(r.y));
      if (r.terminal === "limit1") {
        r.waiter.resolve({ data: hits.slice(0, 1).map((h) => projectRow(h, want)), error: null, count: null });
      } else {
        r.waiter.resolve(
          hits.length > 1
            ? { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" }, count: null }
            : { data: hits.length === 1 ? projectRow(hits[0], want) : null, error: null, count: null },
        );
      }
    }
  }

  async function flush(): Promise<void> {
    const ids = [...idGroups.values()];
    const pairs = [...pairGroups.values()];
    const checked = [...checkedGroups.values()];
    const attachments = [...postMediaGroups.values()];
    postMediaGroups.clear();
    idGroups.clear();
    pairGroups.clear();
    checkedGroups.clear();
    await Promise.all([...ids.map(flushIdGroup), ...pairs.map(flushPairGroup), ...checked.map(flushCheckedGroup), ...attachments.map(flushAttachments)]);
  }

  // A page of plain post shares must not issue a post_media read per card.
  // Verify the count before partitioning the batch: a truncated response must
  // never masquerade as "no attachments" and revive a moderated legacy URL.
  async function flushAttachments(group: IdGroup): Promise<void> {
    const ids = [...group.byId.keys()];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const chunk = ids.slice(i, i + ID_CHUNK);
      let rows: Record<string, unknown>[] = [];
      let error: unknown = null;
      try {
        stats.issued += 1;
        const res = await realFrom('post_media').select(withColumns(group.cols, ['post_id']), {count:'exact'}).in('post_id', chunk);
        if (res.error || !Array.isArray(res.data) || res.count !== res.data.length) throw res.error ?? new Error('incomplete post attachments');
        rows = res.data;
        if (rows.some(row => !chunk.includes(String(row.post_id)))) throw new Error('unexpected post attachment');
      } catch (err) { error = err; }
      for (const id of chunk) {
        const items = rows.filter(row => row.post_id === id).map(row => projectRow(row, columnsOf(group.cols)));
        for (const waiter of group.byId.get(id) ?? []) {
          stats.coalesced += 1;
          waiter.resolve({data: error ? null : items, error, count:null});
        }
      }
    }
  }

  async function flushCheckedGroup(g: CheckedGroup): Promise<void> {
    const ids = [...new Set(g.reqs.flatMap(r => r.ids))];
    const rows: Array<Record<string, unknown>> = [];
    let error: unknown = null;
    try {
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const part = ids.slice(i, i + ID_CHUNK);
        stats.issued += 1;
        const result = await realFrom(g.table).select(withColumns(g.cols, ['id']), { count: 'exact' }).in('id', part).limit(part.length + 1);
        if (result.error || !Array.isArray(result.data) || !Number.isInteger(result.count)
            || result.count !== result.data.length || result.data.length > part.length
            || result.data.some((r: any) => !r || !part.includes(r.id))
            || new Set(result.data.map((r: any) => r.id)).size !== result.data.length) {
          throw result.error ?? new Error('Incomplete canonical batch');
        }
        rows.push(...result.data);
      }
    } catch (err) { error = err ?? new Error('Canonical batch unreadable'); }
    for (const r of g.reqs) {
      stats.coalesced += 1;
      const hits = rows.filter(row => r.ids.includes(String(row.id)));
      r.waiter.resolve(error ? { data: null, error, count: null }
        : { data: hits.map(row => projectRow(row, columnsOf(g.cols))), error: null, count: hits.length });
    }
  }

  /** One row by its id, out of the read that this turn's askers share. */
  function rowById(table: string, cols: string, id: string): Promise<Answer> {
    return new Promise<Answer>((resolve) => {
      const gk = `${table}\u0000${cols}`;
      let g = idGroups.get(gk);
      if (!g) { g = { table, cols, byId: new Map() }; idGroups.set(gk, g); }
      const list = g.byId.get(id) ?? [];
      list.push({ resolve });
      g.byId.set(id, list);
      schedule();
    });
  }

  function recordingBuilder(table: string): any {
    const calls: Call[] = [];
    let settled: Promise<Answer> | null = null;

    const run = (): Promise<Answer> => {
      if (settled) return settled;
      if (table === 'post_media' && calls.length === 2 && calls[0][0] === 'select' && calls[0][1].length === 1
          && typeof calls[0][1][0] === 'string' && SIMPLE_COLUMNS.test(calls[0][1][0])
          && calls[1][0] === 'eq' && calls[1][1][0] === 'post_id' && typeof calls[1][1][1] === 'string') {
        const cols = calls[0][1][0], id = calls[1][1][1];
        settled = new Promise<Answer>(resolve => {
          const group = postMediaGroups.get(cols) ?? { table, cols, byId: new Map<string, Waiter[]>() };
          postMediaGroups.set(cols, group);
          const waiters = group.byId.get(id) ?? []; waiters.push({resolve}); group.byId.set(id, waiters);
          schedule();
        });
        return settled;
      }
      const shape = coalescableShape(calls);
      if (shape?.kind === 'checked_ids') {
        settled = new Promise<Answer>((resolve) => {
          const gk = `${table}\u0000${shape.cols}`;
          let g = checkedGroups.get(gk);
          if (!g) { g = { table, cols: shape.cols, reqs: [] }; checkedGroups.set(gk, g); }
          g.reqs.push({ ids: shape.ids, waiter: { resolve } });
          schedule();
        });
        return settled;
      }
      if (shape?.kind === "id") return settled = rowById(table, shape.cols, key(shape.id));
      if (shape?.kind === "account_ids") {
        settled = Promise.all(shape.ids.map((id) => rowById(table, shape.cols, id))).then((rows) => {
          const failed = rows.find((r) => r.error);
          return failed ?? { data: rows.flatMap((r) => r.data ?? []), error: null, count: null };
        });
        return settled;
      }
      if (shape?.kind === "pair") {
        settled = new Promise<Answer>((resolve) => {
          const gk = `${table}\u0000${shape.cols}\u0000${shape.a}\u0000${shape.b}`;
          let g = pairGroups.get(gk);
          if (!g) { g = { table, cols: shape.cols, a: shape.a, b: shape.b, reqs: [] }; pairGroups.set(gk, g); }
          g.reqs.push({ x: shape.x, y: shape.y, terminal: shape.terminal, waiter: { resolve } });
          schedule();
        });
        return settled;
      }
      // Not a shape this wrapper understands: the chain, exactly as written.
      stats.issued += 1;
      let q: any = realFrom(table);
      for (const [m, args] of calls) q = q[m](...args);
      settled = Promise.resolve(q) as Promise<Answer>;
      return settled;
    };

    const target = {
      then(onFulfilled?: (v: Answer) => unknown, onRejected?: (e: unknown) => unknown) {
        return run().then(onFulfilled, onRejected);
      },
      catch(onRejected?: (e: unknown) => unknown) {
        return run().catch(onRejected);
      },
      finally(onFinally?: () => void) {
        return run().finally(onFinally);
      },
    };
    const proxy: any = new Proxy(target, {
      get(t, prop) {
        if (prop in t) return (t as any)[prop];
        if (typeof prop === "symbol") return undefined;
        return (...args: unknown[]) => {
          calls.push([prop, args]);
          return proxy;
        };
      },
    });
    return proxy;
  }

  return wrapperOf(new Proxy(real, {
    get(t, prop, receiver) {
      if (prop === "from") return (table: string) => recordingBuilder(table);
      const v = Reflect.get(t, prop, receiver);
      return typeof v === "function" ? v.bind(t) : v;
    },
  }) as C, real); // the rules behind it still know the real database: there, "no profile" is no answer
}

/** What a row holds of the three reads that embed the restrictions of an account: the author of a post, the account gate, and the owners of a page. */
function accountColumns(cols: string): string[] | null {
  if (cols === SHARED_AUTHOR_SELECT) return ['id','handle','is_private','account_status','user_account_states'];
  if (cols === ACCOUNT_STATE_GATE_SELECT) return ['account_status','user_account_states'];
  return cols === `id, ${ACCOUNT_STATE_GATE_SELECT}` ? ['id','account_status','user_account_states'] : null;
}

/** `.select(<one of those>).in("id", ids)`, or null. */
function accountIds([select, picked]: Call, [filter, by]: Call): { kind: "account_ids"; cols: string; ids: string[] } | null {
  const cols = picked[0], ids = by[1];
  if (select !== "select" || picked.length !== 1 || typeof cols !== "string" || (!accountColumns(cols) && cols !== "id, date_of_birth")) return null; // or their ages (resolveGateAges)
  if (filter !== "in" || by.length !== 2 || by[0] !== "id" || !Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === "string")) return null;
  return { kind: "account_ids", cols, ids: [...new Set(ids as string[])] };
}

/**
 * An in-memory database for the path of a notice: enough of PostgREST for the
 * readers that decide it, and the guarded writer of `notifications` (4362) with
 * its primary key. A filter that is not modelled throws. `unreadable` tables
 * answer every read with an error, as PostgREST does.
 *
 * CHECKED AGAINST THE REAL CLIENT by supabaseContract.test.ts.
 * NOT MODELLED:
 *   error/unknown-column-42703 (no schema)
 *   failure/read-error-resolves and failure/read-error-under-maybeSingle (an
 *     error without a code)
 *   failure/write-error-resolves
 *   insert/unique-violation-23505
 *   rls/denied-read-yields-zero-rows
 *   rls/denied-write-yields-42501
 *   rpc/success, rpc/error-resolves (any rpc but the one above)
 */
import { randomUUID } from "node:crypto";
import { orPredicate } from "./postgrestOrFilter.js";
import { exactlyOne, sameValue } from "./choicesDb.js";

export type Row = Record<string, any>;
export interface NoticesDb { from: (table: string) => any; rpc: (name: string, args: Row) => any; tables: Record<string, Row[]>; unreadable: Set<string> }

export function makeNoticesDb(tables: Record<string, Row[]>): NoticesDb {
  const rowsOf = (name: string) => (tables[name] ??= []);
  const db: NoticesDb = { tables, unreadable: new Set(), from: (name) => builder(name), rpc: (name, args) => Promise.resolve().then(() => call(name, args)) };

  function call(name: string, { p_row: row, p_fence: fence }: Row) {
    if (name !== "notification_insert_unless_duplicate") return { data: null, error: { code: "PGRST202", message: `${name} is not here` } };
    const mine = rowsOf("notifications").filter((n) => n.user_id === row.user_id);
    for (const rule of fence as Row[]) {
      const hit = rule.rule === "recent" && mine.some((n) => n.category === rule.category && n.source_type === rule.source_type && n.source_id === rule.source_id &&
        (rule.event_type == null || n.event_type === rule.event_type) && n.created_at > rule.since);
      if (hit) return { data: { outcome: "duplicate", reason: rule.reason }, error: null };
    }
    if (row.id && rowsOf("notifications").some((n) => n.id === row.id)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
    const made = { id: randomUUID(), created_at: new Date().toISOString(), read_at: null, dismissed_at: null, ...structuredClone(row) };
    rowsOf("notifications").push(made);
    return { data: { outcome: "created", row: structuredClone(made) }, error: null };
  }

  function builder(name: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let order: [string, boolean][] = [], limit = Infinity, counted = false, head = false, returning = false;
    let write: (() => Row[]) | null = null;
    const keep = (test: (row: Row) => boolean) => { filters.push(test); return b; };
    const tests: Record<string, (held: any, wanted: any) => boolean> = {
      eq: sameValue, is: (h, w) => (h ?? null) === w, neq: (h, w) => h != null && h !== w,
      gt: (h, w) => h != null && h > w, gte: (h, w) => h != null && h >= w, lt: (h, w) => h != null && h < w, lte: (h, w) => h != null && h <= w,
      in: (h, w) => (Array.isArray(w) ? w : String(w).replace(/^\(|\)$/g, "").split(",").map((one) => one.replace(/"/g, ""))).includes(h),
      ilike: (h, w) => { if (/[%_]/.test(w)) throw new Error("noticesDb: no wildcards"); return String(h ?? "").toLowerCase() === String(w).toLowerCase(); },
      like: (h, w) => { if (!/^[^%]*%$/.test(w)) throw new Error("noticesDb: only a prefix"); return String(h ?? "").startsWith(w.slice(0, -1)); },
    };
    const run = () => {
      if (!write && db.unreadable.has(name)) return { data: null, count: null, error: { message: `${name} unreadable` } };
      let rows = write ? write() : rowsOf(name).filter((row) => filters.every((f) => f(row)));
      for (const [key, up] of [...order].reverse()) rows = [...rows].sort((a, z) => (a[key] < z[key] ? -1 : a[key] > z[key] ? 1 : 0) * (up ? 1 : -1));
      return { data: head || (write && !returning) ? null : structuredClone(rows.slice(0, limit)), count: counted ? rows.length : null, error: null };
    };
    const hit = () => rowsOf(name).filter((row) => filters.every((f) => f(row)));
    const b: any = {
      select: (_: string, o?: Row) => { returning = true; counted ||= !!o?.count; head ||= !!o?.head; return b; },
      not: (k: string, op: string, w: unknown) => keep((row) => !tests[op]!(row[k], w)),
      or: (expr: string) => keep(orPredicate(expr)),
      order: (k: string, o?: Row) => { order.push([k, o?.ascending !== false]); return b; },
      limit: (n: number) => { limit = n; return b; },
      insert: (sent: Row | Row[]) => { write = () => { const made = [sent].flat().map((one) => ({ id: randomUUID(), ...structuredClone(one) })); rowsOf(name).push(...made); return made; }; return b; },
      update: (patch: Row) => { write = () => { const rows = hit(); for (const row of rows) Object.assign(row, structuredClone(patch)); return rows; }; return b; },
      upsert: (sent: Row, o?: Row) => {
        write = () => {
          const key = o?.onConflict ?? "id", held = rowsOf(name).find((row) => row[key] === sent[key]);
          if (held && o?.ignoreDuplicates) return [];
          if (held) Object.assign(held, structuredClone(sent)); else rowsOf(name).push(structuredClone(sent));
          return [sent];
        };
        return b;
      },
      delete: () => { write = () => { const gone = hit(); tables[name] = rowsOf(name).filter((row) => !gone.includes(row)); return gone; }; return b; },
      maybeSingle: async () => exactlyOne(run(), false),
      single: async () => exactlyOne(run(), true),
      then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    for (const op of Object.keys(tests)) b[op] = (k: string, w: unknown) => keep((row) => tests[op]!(row[k], w));
    return b;
  }
  return db;
}

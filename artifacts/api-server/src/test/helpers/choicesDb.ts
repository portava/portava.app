/**
 * An in-memory database for the Compass choices: enough of PostgREST for the
 * store (conditional updates, first saves that meet) and for simple readers.
 * `unreadable` tables answer every read with an error, as PostgREST does;
 * `beforeUpdate` runs between a read and the write that follows it.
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
 *   rpc/success, rpc/error-resolves, rpc/unknown-function (no rpc)
 *   select/count-exact, range
 */
type Row = Record<string, any>;
export interface ChoicesDb { from: (table: string) => any; tables: Record<string, Row[]>; unreadable: Set<string>; beforeUpdate: ((table: string) => void) | null }

/** The value that a filter names, as the type the column holds. */
export function sameValue(held: unknown, wanted: unknown): boolean {
  if (Array.isArray(held) && typeof wanted === "string") {
    const inner = wanted.slice(1, -1);
    const parts = inner === "" ? [] : [...inner.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(.)/g, "$1"));
    return JSON.stringify(held) === JSON.stringify(parts);
  }
  if (held && typeof held === "object" && typeof wanted === "string") {
    const sorted = (o: Row) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    return sorted(held as Row) === sorted(JSON.parse(wanted) as Row);
  }
  return held === wanted;
}

/** What `maybeSingle` and `single` (needed) make of the rows. */
export const exactlyOne = (r: { data: any[] | null; error: any }, needed: boolean) => {
  const n = r.data?.length ?? 0;
  if (r.error || n === 1 || (n === 0 && !needed)) return { data: r.data?.[0] ?? null, error: r.error };
  return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
};

export function makeChoicesDb(tables: Record<string, Row[]> = {}): ChoicesDb {
  const db: ChoicesDb = { tables, unreadable: new Set(), beforeUpdate: null, from: (name: string) => builder(name) };
  const rowsOf = (name: string) => (tables[name] ??= []);

  function builder(name: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let write: (() => Row[]) | null = null;
    let returning = false, most = Infinity;
    const sorts: ((a: Row, b: Row) => number)[] = [];
    const match = () => rowsOf(name).filter((row) => filters.every((f) => f(row)));
    const run = () => {
      if (!write && db.unreadable.has(name)) return { data: null, error: { message: `${name} unreadable` } };
      const rows = structuredClone(write ? write() : match().sort((a, b) => sorts.reduce((so, by) => so || by(a, b), 0)).slice(0, most));
      return { data: write && !returning ? null : rows, error: null };
    };
    const b: any = {
      select: () => { returning = true; return b; },
      eq: (k: string, v: unknown) => { filters.push((row) => sameValue(row[k], v)); return b; },
      neq: (k: string, v: unknown) => { filters.push((row) => row[k] !== v); return b; },
      is: (k: string, v: unknown) => { filters.push((row) => (row[k] ?? null) === v); return b; },
      in: (k: string, vs: unknown[]) => { filters.push((row) => vs.includes(row[k])); return b; },
      order: (k: string, o?: { ascending?: boolean }) => { // an empty value counts as the largest, as in Postgres
        const up = o?.ascending === false ? -1 : 1;
        sorts.push((x, y) => { const [p, q] = [x[k] ?? null, y[k] ?? null]; return p === q ? 0 : up * (p === null || (q !== null && p > q) ? 1 : -1); });
        return b;
      },
      limit: (n: number) => { most = n; return b; }, range: () => b,
      lte: (k: string, v: any) => { filters.push((row) => row[k] != null && row[k] <= v); return b; },
      gt: (k: string, v: any) => { filters.push((row) => row[k] != null && row[k] > v); return b; },
      gte: (k: string, v: any) => { filters.push((row) => row[k] != null && row[k] >= v); return b; },
      or: () => b, not: () => b, filter: () => b, // not applied: what they would leave out is served
      insert: (sent: Row | Row[]) => { write = () => { const made = [sent].flat(); rowsOf(name).push(...structuredClone(made)); return made; }; return b; },
      update: (patch: Row) => {
        write = () => { db.beforeUpdate?.(name); const hit = match(); for (const row of hit) Object.assign(row, structuredClone(patch)); return hit; };
        return b;
      },
      upsert: (sent: Row, options?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        write = () => {
          db.beforeUpdate?.(name);
          const key = options?.onConflict ?? "id";
          const held = rowsOf(name).find((row) => row[key] === sent[key]);
          if (held && options?.ignoreDuplicates) return [];
          const written = JSON.parse(JSON.stringify(sent)); if (held) Object.assign(held, written); else rowsOf(name).push(written); // as the client sends it: without what is undefined
          return [held ?? sent]; // the whole row as it is stored, as PostgREST answers
        };
        return b;
      },
      delete: () => { write = () => { const gone = match(); tables[name] = rowsOf(name).filter((row) => !gone.includes(row)); return gone; }; return b; },
      maybeSingle: async () => exactlyOne(run(), false),
      single: async () => exactlyOne(run(), true),
      then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    return b;
  }
  return db;
}

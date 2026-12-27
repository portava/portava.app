/**
 * An in-memory stand-in for the PostgREST client, for the trip crew's shares and settings. Filters, conditional updates,
 * defaults and returned rows behave as the database does, because the order of two changes is decided by them.
 */
type Row = Record<string, any>;
export interface Query { table: string; op: "select" | "insert" | "update" | "upsert" | "delete"; row?: any }
export interface CrewStore {
  tables: Record<string, Row[]>;
  client: any;
  /** Runs before a query does its work; a promise holds the query back. */
  before: (q: Query) => unknown;
  /** Which queries fail, as the database does: the client resolves with an error. */
  fails: (q: Query) => boolean; /** Which queries get an empty 404: the client gives neither an error nor data then. */ silent: (q: Query) => boolean;
}

const DEFAULTS: Record<string, () => Row> = {
  trip_crew_location_sessions: () => ({ status: "active", started_at: new Date().toISOString(), created_at: new Date().toISOString(), stopped_at: null, purpose: "live_session_sharing" }),
  trip_crew_location_events: () => ({ created_at: new Date().toISOString() }),
  trip_crew_location_preferences: () => ({ default_visibility: "city_only", ghost_mode_enabled: false, share_arrival_status: true, share_safe_return_status: false, updated_at: new Date().toISOString() }),
};

/** The words that the table takes (trip_crew_location_events_event_type_check). A row with any other word is refused. */
const EVENT_TYPES = ["ghost_on", "ghost_off", "live_share_start", "live_share_end", "live_share_started", "live_share_stopped", "live_share_expired", "access_revoked"];
const comparable = (v: any): any => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : v);
const OPS: Record<string, (a: any, b: any) => boolean> = {
  eq: (a, b) => (Array.isArray(a) ? `{${a.join(",")}}` : a) === b, neq: (a, b) => a !== b, is: (a, b) => (a ?? null) === b,
  lt: (a, b) => a != null && comparable(a) < comparable(b), lte: (a, b) => a != null && comparable(a) <= comparable(b),
  gt: (a, b) => a != null && comparable(a) > comparable(b), gte: (a, b) => a != null && comparable(a) >= comparable(b),
};

export function crewStore(tables: Record<string, Row[]>, users: Record<string, string> = {}): CrewStore {
  let next = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []), filters: Array<(r: Row) => boolean> = [];
    let q: Query = { table, op: "select" }, options: any = {}, single = false, limit = Infinity;
    let counted = false;
    const run = async (): Promise<{ data: any; error: any; count?: number }> => {
      await store.before(q);
      if (store.fails(q)) return { data: null, error: { code: "57014", message: `${table} did not answer` } }; if (store.silent(q)) return { data: null, error: null };
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      let out: Row[] = hit;
      if (q.op === "insert" || q.op === "upsert") {
        out = []; if (table === "trip_crew_location_events" && [q.row].flat().some((given) => !EVENT_TYPES.includes(given.event_type))) return { data: null, error: { code: "23514", message: "violates check constraint" } };
        for (const given of [q.row].flat()) {
          const held = q.op === "upsert" ? rows.find((r) => String(options.onConflict).split(",").every((c) => r[c] === given[c])) : undefined;
          if (held && options.ignoreDuplicates) continue;
          if (held) Object.assign(held, given); else rows.push({ id: `row-${++next}`, ...DEFAULTS[table]?.(), ...given });
          out.push(held ?? rows[rows.length - 1]!);
        }
      } else if (q.op === "update") for (const r of hit) Object.assign(r, q.row);
      else if (q.op === "delete") tables[table] = rows.filter((r) => !hit.includes(r));
      const data = out.slice(0, limit).map((r) => ({ ...r }));
      return { data: single ? data[0] ?? null : data, error: null, ...(counted ? { count: out.length } : {}) };
    };
    const b: any = {
      select: (_c?: string, o?: { count?: string }) => { counted ||= o?.count === "exact"; return b; }, order: () => b, limit: (n: number) => { limit = n; return b; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return b; },
      or: (text: string) => {
        const parts = text.split(",").map((part) => { const [col, op, ...rest] = part.split("."); return { col: col!, op: op!, val: rest.join(".") }; });
        filters.push((r) => parts.some(({ col, op, val }) => OPS[op]!(r[col], val === "null" ? null : val))); return b;
      },
      maybeSingle: () => { single = true; return run(); }, single: () => { single = true; return run(); },
      then: (yes: any, no: any) => run().then(yes, no),
    };
    for (const op of Object.keys(OPS)) b[op] = (c: string, v: any) => { filters.push((r) => OPS[op]!(r[c], v)); return b; };
    for (const op of ["insert", "update", "upsert", "delete"] as const) b[op] = (sent: any, o: any) => { const row = sent && JSON.parse(JSON.stringify(sent)); q = { table, op, row }; // as the client sends it: a field that is undefined is left out
      options = o ?? {}; return b; };
    return b;
  };
  const store: CrewStore = {
    tables, before: () => undefined, fails: () => false, silent: () => false,
    client: { from, auth: { getUser: async (token: string) => (users[token] ? { data: { user: { id: users[token] } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) } },
  };
  return store;
}

/** A promise that the test lets go. */
export function gate(): { open: () => void; opened: Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>((yes) => { open = yes; });
  return { open, opened };
}

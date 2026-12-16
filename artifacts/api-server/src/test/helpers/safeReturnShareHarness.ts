/**
 * A controllable store and the real mounted routers, for the Safe Return
 * live-share suites.
 *
 * WHAT IS REAL: `routes/safeReturn.ts`, `routes/notifications.ts`, every service
 * they call, `requireUser`, and an HTTP round trip over an ephemeral loopback
 * port. WHAT IS NOT: the database. `ShareStore` is an in-memory stand-in for the
 * PostgREST client, so nothing here proves a property of Postgres itself.
 *
 * WHY THE STAND-IN IS STRICT. A lenient fake hides exactly the defects these
 * suites look for, so this one:
 *   - projects the columns a select names, and answers 42703 for one the table
 *     does not have;
 *   - resolves an embed through the declared foreign key, and answers PGRST200
 *     for a relationship that does not exist;
 *   - applies the 0167 foreign-key actions when a row is deleted
 *     (`recipient_contact_id` is ON DELETE SET NULL);
 *   - answers `.single()` on no rows with PGRST116, as PostgREST does.
 *
 * Races are driven by `pause`, never by a sleep: a test stops one named
 * statement, changes the world, and lets the statement go.
 */
import http from "node:http";
import { mock } from "node:test";
import express from "express";
import { _setTestClient } from "../../lib/http.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import safeReturnRouter from "../../routes/safeReturn.js";
import notificationsRouter from "../../routes/notifications.js";

// ── Synthetic people and rows ────────────────────────────────────────────────

const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

export const SHARER = uuid("a001");
export const RECIPIENT = uuid("b001");
export const OTHER_CONTACT_USER = uuid("b002");
export const STRANGER = uuid("f001");
export const OTHER_TRAVELER = uuid("a002");
export const SESSION = uuid("c001");
export const OTHER_SESSION = uuid("c002");
export const CONTACT = uuid("d001");
export const OTHER_CONTACT = uuid("d002");
export const OTHER_SESSION_CONTACT = uuid("d003");
export const SHARE = uuid("e001");
export const OTHER_SHARE = uuid("e002");

export const T0 = Date.parse("2026-12-16T12:00:00.000Z");
export const MINUTE = 60_000;
export const iso = (ms: number) => new Date(ms).toISOString();

/** Values that must never appear in anything a recipient, or anyone but the sharer, is sent. */
export const PRIVATE = {
  realName: "Synthetic Realname",
  lat: 16.054407,
  lng: 108.202167,
  district: "Synthetic District",
  formatted: "12 Synthetic Street",
  emergencyNote: "synthetic emergency note",
  contactPhone: "+15550100",
  contactEmail: "synthetic-contact@example.test",
} as const;

export const AREA = "Synthetic City, Synthetic Country";

type Row = Record<string, any>;

// ── Schema the fake enforces ─────────────────────────────────────────────────

/** Column lists copied from lib/database.types.ts. A table not listed is unchecked. */
const COLUMNS: Record<string, readonly string[]> = {
  safe_return_sessions: [
    "id", "user_id", "plan_item_id", "trip_id", "subgroup_id", "status", "trigger_reason",
    "escalation_level", "timer_start_at", "timer_end_at", "last_prompt_at",
    "last_safe_confirmation_at", "trusted_circle_enabled", "live_share_enabled",
    "notify_host_enabled", "notify_trip_crew_enabled", "emergency_note", "closed_at",
    "created_at", "updated_at",
  ],
  safe_return_contacts: [
    "id", "session_id", "contact_user_id", "contact_name", "contact_phone", "contact_email",
    "contact_method", "can_receive_live_location", "notified_at", "acknowledged_at", "created_at",
  ],
  safe_return_live_shares: [
    "id", "session_id", "user_id", "recipient_user_id", "recipient_contact_id", "status",
    "started_at", "expires_at", "stopped_at", "last_location_snapshot_id", "created_at",
  ],
  safe_return_events: ["id", "session_id", "user_id", "event_type", "metadata", "created_at"],
  user_location_state: [
    "user_id", "accuracy_meters", "city", "country", "country_code", "district",
    "formatted_location", "geog", "last_known_at", "lat", "lng", "manual_city", "manual_country",
    "manual_selected_at", "permission_status", "source", "updated_at",
  ],
};

interface Relation { kind: "one" | "many"; from: string; to: string; fk: string }

const RELATIONS: Record<string, Relation> = {
  "safe_return_live_shares>safe_return_sessions": {
    kind: "one", from: "session_id", to: "id", fk: "safe_return_live_shares_session_id_fkey",
  },
  "safe_return_live_shares>safe_return_contacts": {
    kind: "one", from: "recipient_contact_id", to: "id", fk: "safe_return_live_shares_recipient_contact_id_fkey",
  },
  "profiles>user_account_states": {
    kind: "many", from: "id", to: "user_id", fk: "user_account_states_user_id_fkey",
  },
};

// ── The store ────────────────────────────────────────────────────────────────

export interface Statement {
  table: string;
  kind: "select" | "insert" | "update" | "delete";
  columns: string;
  /** Every table the statement reads, the embedded ones included. */
  touches: string[];
  filters: Array<{ col: string; op: string; val: any }>;
  patch: Row | null;
}

export type Match = (s: Statement) => boolean;

export interface Pause {
  /** Resolves when the statement arrives and stops. */
  reached: Promise<void>;
  release(): void;
}

interface Gate extends Pause { match: Match; when: "before" | "after"; arrive(): void; released: Promise<void> }
interface Failure { match: Match; error: Row; afterCommit: boolean; remaining: number }

export const OUTAGE = { code: "57P01", message: "terminating connection due to administrator command" };

function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const EMBED = /^(?:(\w+):)?(\w+)(?:!(\w+))?\((.*)\)$/s;

function readPath(row: Row, col: string): any {
  if (!col.includes("->>")) return row[col];
  const [base, key] = col.split("->>") as [string, string];
  return row[base]?.[key];
}

function comparable(col: string, v: any): any {
  if (typeof v === "string" && /_at$/.test(col)) { const t = Date.parse(v); if (!Number.isNaN(t)) return t; }
  return v;
}

function test(row: Row, col: string, op: string, val: any): boolean {
  const left = comparable(col, readPath(row, col));
  if (op === "is") return (left ?? null) === (val === "null" ? null : val);
  if (op === "not.is") return (left ?? null) !== (val === "null" ? null : val);
  if (op === "in") return (val as any[]).includes(left);
  if (left === null || left === undefined || val === null || val === undefined) return false; // SQL NULL
  const right = comparable(col, val);
  switch (op) {
    case "eq": return left === right;
    case "neq": return left !== right;
    case "lt": return left < right;
    case "lte": return left <= right;
    case "gt": return left > right;
    case "gte": return left >= right;
    default: throw new Error(`ShareStore: unsupported operator ${op}`);
  }
}

function testOr(row: Row, expression: string): boolean {
  return splitTopLevel(expression).some((term) => {
    const and = /^and\((.*)\)$/s.exec(term);
    if (and) return splitTopLevel(and[1]!).every((t) => testOr(row, t));
    const [, col, op, val] = /^([^.]+)\.(\w+)\.(.*)$/s.exec(term)!;
    return test(row, col!, op!, val);
  });
}

export class ShareStore {
  readonly tables: Record<string, Row[]> = {};
  readonly log: Statement[] = [];
  private readonly gates: Gate[] = [];
  private readonly failures: Failure[] = [];
  private nextId = 0x1000;

  rows(table: string): Row[] { return (this.tables[table] ??= []); }
  row(table: string, id: string): Row {
    const found = this.rows(table).find((r) => r.id === id);
    if (!found) throw new Error(`ShareStore: no ${table} row ${id}`);
    return found;
  }

  /** Stop the first statement matching `match`, before it is evaluated or after. One shot. */
  pause(match: Match, when: "before" | "after" = "before"): Pause {
    let arrive!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((r) => { arrive = r; });
    const released = new Promise<void>((r) => { release = r; });
    const gate: Gate = { match, when, reached, released, arrive, release };
    this.gates.push(gate);
    return gate;
  }

  /**
   * Fail matching statements. `afterCommit` applies the write and then loses the
   * answer, which is what a dropped connection looks like to the caller.
   */
  fail(match: Match, opts: { error?: Row; afterCommit?: boolean; times?: number } = {}): void {
    this.failures.push({
      match, error: opts.error ?? OUTAGE, afterCommit: opts.afterCommit ?? false, remaining: opts.times ?? Infinity,
    });
  }
  heal(): void { this.failures.length = 0; }

  /** Delete a contact the way 0167's foreign keys do: the share survives with a NULL contact. */
  deleteContact(id: string): void {
    this.tables.safe_return_contacts = this.rows("safe_return_contacts").filter((r) => r.id !== id);
    for (const s of this.rows("safe_return_live_shares")) {
      if (s.recipient_contact_id === id) s.recipient_contact_id = null;
    }
  }

  private async gateFor(s: Statement, when: "before" | "after"): Promise<void> {
    const i = this.gates.findIndex((g) => g.when === when && g.match(s));
    if (i < 0) return;
    const [gate] = this.gates.splice(i, 1);
    gate!.arrive();
    await gate!.released;
  }

  async run(s: Statement, evaluate: () => { data: any; error: any; count?: number | null }) {
    this.log.push(s);
    await this.gateFor(s, "before");
    const failure = this.failures.find((f) => f.remaining > 0 && f.match(s));
    if (failure) failure.remaining -= 1;
    const lost = { data: null, error: failure?.error ?? null, count: null };
    const answer = failure && !failure.afterCommit ? lost : structuredClone(evaluate());
    await this.gateFor(s, "after");
    return failure ? lost : answer;
  }

  insertRow(table: string, input: Row): Row {
    const now = iso(Date.now());
    const id = input.id ?? uuid((this.nextId++).toString(16));
    const defaults: Row = table === "safe_return_live_shares"
      ? { status: "active", started_at: now, stopped_at: null, last_location_snapshot_id: null, created_at: now }
      : table === "notifications"
        ? { read_at: null, dismissed_at: null, created_at: now }
        : { created_at: now };
    const row = { ...defaults, ...structuredClone(input), id };
    this.rows(table).push(row);
    return row;
  }

  project(table: string, columns: string, row: Row): { row?: Row; error?: Row } {
    const out: Row = {};
    for (const item of splitTopLevel(columns)) {
      if (item === "*") { Object.assign(out, row); continue; }
      const embed = EMBED.exec(item);
      if (embed) {
        const [, alias, target, hint, inner] = embed as unknown as [string, string | undefined, string, string | undefined, string];
        const rel = RELATIONS[`${table}>${target}`];
        if (!rel || (hint && hint !== rel.fk)) {
          return { error: { code: "PGRST200", message: `no relationship ${table} -> ${target} (${hint ?? "no hint"})` } };
        }
        const matches = this.rows(target).filter((r) => row[rel.from] != null && r[rel.to] === row[rel.from]);
        const projected: Row[] = [];
        for (const m of matches) {
          const p = this.project(target, inner, m);
          if (p.error) return p;
          projected.push(p.row!);
        }
        out[alias ?? target] = rel.kind === "one" ? (projected[0] ?? null) : projected;
        continue;
      }
      if (COLUMNS[table] && !COLUMNS[table]!.includes(item)) {
        return { error: { code: "42703", message: `column ${table}.${item} does not exist` } };
      }
      out[item] = row[item] ?? null;
    }
    return { row: out };
  }

  from(table: string): any {
    const store = this;
    const s: Statement = { table, kind: "select", columns: "*", touches: [table], filters: [], patch: null };
    let ors: string[] = [];
    let limit = Infinity;
    let offset = 0;
    let order: { col: string; ascending: boolean } | null = null;
    let mode: "list" | "single" | "maybe" = "list";
    let head = false;
    let returning = false;
    let inserts: Row[] = [];

    const evaluate = () => {
      const unknown = s.filters.find((f) => COLUMNS[table] && !f.col.includes("->>") && !COLUMNS[table]!.includes(f.col))?.col
        ?? Object.keys(s.patch ?? {}).find((c) => COLUMNS[table] && !COLUMNS[table]!.includes(c));
      if (unknown) return { data: null, error: { code: "42703", message: `column ${table}.${unknown} does not exist` } };

      let hit: Row[];
      if (s.kind === "insert") hit = inserts.map((r) => store.insertRow(table, r));
      else {
        hit = store.rows(table).filter((r) =>
          s.filters.every((f) => test(r, f.col, f.op, f.val)) && ors.every((e) => testOr(r, e)));
        if (s.kind === "update") for (const r of hit) Object.assign(r, structuredClone(s.patch));
        if (s.kind === "delete") store.tables[table] = store.rows(table).filter((r) => !hit.includes(r));
      }
      const count = hit.length;
      if (order) {
        const { col, ascending } = order;
        hit = [...hit].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (ascending ? 1 : -1));
      }
      hit = hit.slice(offset, offset + limit);
      if (s.kind !== "select" && !returning) return { data: null, error: null, count };
      if (head) return { data: null, error: null, count };

      const data: Row[] = [];
      for (const r of hit) {
        const p = store.project(table, s.columns, r);
        if (p.error) return { data: null, error: p.error };
        data.push(p.row!);
      }
      if (mode === "list") return { data, error: null, count };
      if (data.length === 1) return { data: data[0], error: null, count };
      if (data.length === 0 && mode === "maybe") return { data: null, error: null, count };
      return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
    };

    const filter = (op: string) => (col: string, val: any) => { s.filters.push({ col, op, val }); return b; };
    const b: any = {
      select(columns = "*", opts?: { head?: boolean }) {
        s.columns = columns;
        returning = true;
        head = opts?.head === true;
        for (const item of splitTopLevel(columns)) {
          const e = EMBED.exec(item);
          if (e) s.touches.push(e[2]!);
        }
        return b;
      },
      insert(rows: Row | Row[]) { s.kind = "insert"; inserts = Array.isArray(rows) ? rows : [rows]; s.patch = inserts[0] ?? null; return b; },
      upsert(rows: Row | Row[]) { return b.insert(rows); },
      update(patch: Row) { s.kind = "update"; s.patch = patch; return b; },
      delete() { s.kind = "delete"; return b; },
      eq: filter("eq"), neq: filter("neq"), lt: filter("lt"), lte: filter("lte"), gt: filter("gt"), gte: filter("gte"),
      in: filter("in"), is: filter("is"),
      not(col: string, op: string, val: any) { return filter(`not.${op}`)(col, val); },
      or(expression: string) { ors = [...ors, expression]; return b; },
      order(col: string, opts?: { ascending?: boolean }) { order = { col, ascending: opts?.ascending !== false }; return b; },
      limit(n: number) { limit = n; return b; },
      range(a: number, z: number) { offset = a; limit = z - a + 1; return b; },
      single() { mode = "single"; return b; },
      maybeSingle() { mode = "maybe"; return b; },
      then(ok: any, bad: any) { return store.run(s, evaluate).then(ok, bad); },
    };
    return b;
  }

  /** Bearer tokens are the user ids themselves. */
  readonly auth = {
    getUser: async (token: string) => this.rows("profiles").some((p) => p.id === token)
      ? { data: { user: { id: token } }, error: null }
      : { data: { user: null }, error: { message: "invalid" } },
  };
  async rpc() { return { data: null, error: { code: "PGRST202", message: "no such function in this fixture" } }; }
}

// ── Named statements, so a test says which read it stops ─────────────────────

export const touching = (table: string): Match => (s) => s.touches.includes(table);
export const writing = (table: string, kind: "insert" | "update"): Match => (s) => s.table === table && s.kind === kind;
export const readsArea: Match = (s) => s.table === "user_location_state" && s.kind === "select";
/** The view's read of who is sharing, not the account gate's read of who is calling. */
export const readsSharerProfile: Match = (s) =>
  s.table === "profiles" && s.kind === "select" && s.filters.some((f) => f.col === "id" && f.val === SHARER);

// ── Fixture ──────────────────────────────────────────────────────────────────

export function session(over: Row = {}): Row {
  return {
    id: SESSION, user_id: SHARER, status: "active", escalation_level: 0,
    timer_start_at: iso(T0 - 10 * MINUTE), timer_end_at: iso(T0 + 60 * MINUTE),
    trusted_circle_enabled: false, live_share_enabled: true,
    notify_host_enabled: false, notify_trip_crew_enabled: false,
    plan_item_id: null, trip_id: null, subgroup_id: null, trigger_reason: null,
    emergency_note: PRIVATE.emergencyNote, closed_at: null,
    last_prompt_at: null, last_safe_confirmation_at: null,
    created_at: iso(T0 - 10 * MINUTE), updated_at: iso(T0 - 10 * MINUTE),
    ...over,
  };
}

export function contact(over: Row = {}): Row {
  return {
    id: CONTACT, session_id: SESSION, contact_user_id: RECIPIENT, contact_name: "Synthetic Contact",
    contact_phone: PRIVATE.contactPhone, contact_email: PRIVATE.contactEmail, contact_method: "in_app",
    can_receive_live_location: true, notified_at: null, acknowledged_at: null, created_at: iso(T0 - 10 * MINUTE),
    ...over,
  };
}

export function share(over: Row = {}): Row {
  return {
    id: SHARE, session_id: SESSION, user_id: SHARER, recipient_user_id: RECIPIENT, recipient_contact_id: CONTACT,
    status: "active", started_at: iso(T0 - 5 * MINUTE), expires_at: iso(T0 + 30 * MINUTE), stopped_at: null,
    last_location_snapshot_id: null, created_at: iso(T0 - 5 * MINUTE),
    ...over,
  };
}

/** One traveler with one open session, two contacts, and one live share to the first of them. */
export function seed(over: Record<string, Row[]> = {}): ShareStore {
  const store = new ShareStore();
  const profile = (id: string, handle: string) => ({
    id, handle, username: handle, name: PRIVATE.realName, display_name: PRIVATE.realName, full_name: PRIVATE.realName,
    account_status: "active", expo_push_token: null,
  });
  Object.assign(store.tables, {
    feature_flags: ["safe_return_enabled", "safe_return_live_share_enabled"].map((flag) => ({ flag, enabled: true })),
    profiles: [
      profile(SHARER, "qa_sharer"), profile(RECIPIENT, "qa_recipient"), profile(OTHER_CONTACT_USER, "qa_second"),
      profile(STRANGER, "qa_stranger"), profile(OTHER_TRAVELER, "qa_other"),
    ],
    profile_privacy_settings: [],
    user_account_states: [],
    blocks: [],
    safe_return_sessions: [session()],
    safe_return_contacts: [contact(), contact({ id: OTHER_CONTACT, contact_user_id: OTHER_CONTACT_USER })],
    safe_return_live_shares: [share()],
    safe_return_events: [],
    notifications: [],
    user_location_state: [{
      user_id: SHARER, city: "Synthetic City", country: "Synthetic Country", district: PRIVATE.district,
      formatted_location: PRIVATE.formatted, lat: PRIVATE.lat, lng: PRIVATE.lng, accuracy_meters: 5,
      updated_at: iso(T0 - MINUTE),
    }],
    ...over,
  });
  return store;
}

/** A second open share from the same traveler, on a different session to a different contact row. */
export function withOtherSession(store: ShareStore, over: Row = {}): void {
  store.rows("safe_return_sessions").push(session({ id: OTHER_SESSION, status: "missed" }));
  store.rows("safe_return_contacts").push(contact({ id: OTHER_SESSION_CONTACT, session_id: OTHER_SESSION }));
  store.rows("safe_return_live_shares").push(share({
    id: OTHER_SHARE, session_id: OTHER_SESSION, recipient_contact_id: OTHER_SESSION_CONTACT, ...over,
  }));
}

// ── Clock ────────────────────────────────────────────────────────────────────

/** Only `Date` is mocked: sockets keep real timers, and nothing here waits on one. */
export const clock = {
  start(): void { mock.timers.enable({ apis: ["Date"], now: T0 }); },
  set(ms: number): void { mock.timers.setTime(ms); },
  stop(): void { mock.timers.reset(); },
};

// ── The mounted application ──────────────────────────────────────────────────

export interface Answer { status: number; body: any; text: string; cacheControl?: string }

export class ShareApp {
  private server: http.Server | null = null;
  private constructor(readonly store: ShareStore) {}

  static async start(store: ShareStore): Promise<ShareApp> {
    const app = new ShareApp(store);
    await app.listen();
    return app;
  }

  private async listen(): Promise<void> {
    _setTestClient(this.store, true);
    _setTestServiceClient(this.store as any);
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.log = { error() {}, info() {}, warn() {}, debug() {} };
      next();
    });
    app.use("/api", safeReturnRouter);
    app.use("/api", notificationsRouter);
    const server = http.createServer(app);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    this.server = server;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((r) => server.close(() => r()));
  }

  /** A new process over the same rows: new server, no remembered auth, nothing but what was written. */
  async restart(): Promise<void> { await this.close(); await this.listen(); }

  request(method: string, path: string, as: string, body?: unknown): Promise<Answer> {
    const { port } = this.server!.address() as { port: number };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const r = http.request({
        host: "127.0.0.1", port, method, path: `/api${path}`, agent: false,
        headers: {
          authorization: `Bearer ${as}`,
          ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
        },
      }, (res) => {
        let text = "";
        res.on("data", (c) => { text += c; });
        res.on("end", () => {
          try {
            resolve({status:res.statusCode ?? 0, cacheControl:res.headers["cache-control"], text, body:text ? JSON.parse(text) : null});
          } catch {
            reject(new Error(`Expected JSON from ${method} ${path}, received HTTP ${res.statusCode} with an unreadable body`));
          }
        });
      });
      r.on("error", reject);
      r.end(payload);
    });
  }

  view(as: string = RECIPIENT, shareId: string = SHARE) { return this.request("GET", `/safe-return/live-share/${shareId}`, as); }
  startShare(contactId: string = CONTACT, sessionId: string = SESSION, as: string = SHARER, durationMinutes = 30) {
    return this.request("POST", `/me/safe-return/sessions/${sessionId}/live-share/start`, as, { recipientContactId: contactId, durationMinutes });
  }
  stopShare(shareId: unknown = SHARE, sessionId: string = SESSION, as: string = SHARER) {
    return this.request("POST", `/me/safe-return/sessions/${sessionId}/live-share/stop`, as, { shareId });
  }
  confirm(sessionId: string = SESSION) { return this.request("POST", `/me/safe-return/sessions/${sessionId}/confirm`, SHARER, {}); }
  cancel(sessionId: string = SESSION) { return this.request("POST", `/me/safe-return/sessions/${sessionId}/cancel`, SHARER, {}); }
  extend(minutes: number, sessionId: string = SESSION) {
    return this.request("POST", `/me/safe-return/sessions/${sessionId}/extend`, SHARER, { minutes });
  }
  notices(as: string = RECIPIENT) { return this.request("GET", "/me/notifications", as); }
}

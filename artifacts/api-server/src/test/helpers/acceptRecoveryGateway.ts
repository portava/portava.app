/**
 * acceptRecoveryGateway — a PostgREST-shaped HTTP gateway over DURABLE storage,
 * for the message-request interruption suites. Not a test file.
 *
 * WHY A SERVER AND NOT A FAKE CLIENT. The question these suites ask is what is
 * left behind when the API process dies, or when a write lands and its reply
 * does not. An in-process double cannot answer either: killing the process
 * kills the double, and a "lost reply" has to be spelled as an error object the
 * author chose. Here the API under test is a separate process holding the REAL
 * supabase-js client, so
 *   - a crash is SIGKILL, and what survives is what this gateway stored;
 *   - a lost acknowledgement is a socket closed after the commit, and the error
 *     the handler sees is whatever supabase-js makes of that.
 *
 * TWO STORES, NEVER CONFUSED. `sqliteStore` is SIMULATED storage: one file on
 * disk, one statement at a time, with the primary keys, foreign keys, cascades
 * and unique indexes declared below. It is not PostgreSQL and proves nothing
 * about PostgreSQL's locking. `acceptRecoveryPostgres.ts` supplies the same
 * interface over a disposable local PostgreSQL. `store.kind` says which ran.
 *
 * THE SCHEDULER is the pair of hooks `before` and `after`. `before` runs when a
 * statement has arrived and nothing is stored; `after` runs when it is stored
 * and the caller has not been told. Both may wait, kill a process, drop the
 * socket or answer an error, so a schedule is a function of the statement's
 * label and never of elapsed time.
 *
 * LOUD BY DESIGN: an operator, embed or method it does not model is a 501 that
 * names it, so a new query shape cannot pass unproven.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { DatabaseSync } from "node:sqlite";

type ColumnType = "uuid" | "text" | "timestamptz" | "bool" | "int" | "json";
interface TableDef {
  columns: Record<string, ColumnType>;
  defaults?: Record<string, string | number | boolean>;
  required?: string[];
  primaryKey: string[];
  unique?: Array<{ name: string; columns: string[]; where?: string }>;
  /** column -> table(id), always ON DELETE CASCADE, which is what the deletion graph snapshot records. */
  references?: Record<string, string>;
}

/**
 * The tables an accept touches. Column names come from the committed production
 * schema capture; the cascade from message_threads to members and messages comes
 * from lib/deletion/deletionGraph.snapshot.json. The (thread_id, user_id) key on
 * members is the conflict target groupChatSync.ts already upserts on.
 *
 * NOT DECLARED, because no file in this tree establishes it: any uniqueness on
 * message_requests (sender_id, recipient_id).
 */
export const TABLES: Record<string, TableDef> = {
  profiles: {
    columns: { id: "uuid", handle: "text", name: "text", display_name: "text", username: "text", full_name: "text", avatar_url: "text", account_status: "text", preferred_language: "text", preferred_message_language: "text", default_language: "text", auto_translate_messages: "bool", show_original_messages: "bool", is_private: "bool", tag_permission: "text" },
    defaults: { account_status: "active", auto_translate_messages: true, show_original_messages: true, is_private: false },
    primaryKey: ["id"],
  },
  user_account_states: { columns: { id: "uuid", user_id: "uuid", state: "text", expires_at: "timestamptz" }, primaryKey: ["id"], references: { user_id: "profiles" } },
  blocks: { columns: { id: "uuid", blocker_id: "uuid", blocked_id: "uuid", created_at: "timestamptz" }, primaryKey: ["id"], unique: [{ name: "blocks_pair_uniq", columns: ["blocker_id", "blocked_id"] }] },
  message_requests: {
    columns: { id: "uuid", sender_id: "uuid", recipient_id: "uuid", status: "text", preview_text: "text", created_at: "timestamptz", responded_at: "timestamptz", updated_at: "timestamptz", origin_type: "text", origin_id: "uuid", origin_verified: "bool" },
    defaults: { status: "pending", origin_verified: false }, required: ["sender_id", "recipient_id", "status"],
    primaryKey: ["id"], references: { sender_id: "profiles", recipient_id: "profiles" },
  },
  message_threads: {
    columns: { id: "uuid", created_at: "timestamptz", updated_at: "timestamptz", last_message_at: "timestamptz", status: "text", thread_type: "text", trip_id: "uuid", circle_owner_id: "uuid", title: "text", created_by: "uuid", is_e2ee: "bool" },
    defaults: { status: "active", thread_type: "direct", is_e2ee: false }, primaryKey: ["id"],
  },
  message_thread_members: {
    columns: { thread_id: "uuid", user_id: "uuid", role: "text", joined_at: "timestamptz", muted_at: "timestamptz", archived_at: "timestamptz", left_at: "timestamptz", last_read_at: "timestamptz", visible_from_at: "timestamptz", trip_access_ended_at: "timestamptz" },
    defaults: { role: "member" }, primaryKey: ["thread_id", "user_id"], references: { thread_id: "message_threads", user_id: "profiles" },
  },
  messages: {
    columns: { id: "uuid", thread_id: "uuid", sender_id: "uuid", body: "text", created_at: "timestamptz", edited_at: "timestamptz", deleted_at: "timestamptz", original_language: "text", sender_original_language: "text", language_detection_source: "text", msg_type: "text", subtype: "text", reply_to_id: "uuid", media_url: "text", ciphertext: "text", idempotency_key: "text", client_message_id: "text" },
    defaults: { msg_type: "text" }, primaryKey: ["id"],
    unique: [{ name: "messages_idempotency_uniq", columns: ["thread_id", "sender_id", "idempotency_key"], where: "idempotency_key IS NOT NULL" }],
    references: { thread_id: "message_threads", sender_id: "profiles" },
  },
  message_translations: {
    columns: { id: "uuid", message_id: "uuid", recipient_id: "uuid", source_language: "text", target_language: "text", translated_body: "text", provider: "text", status: "text", error_message: "text", created_at: "timestamptz", updated_at: "timestamptz", confidence: "text", provider_version: "text" },
    primaryKey: ["id"], unique: [{ name: "message_translations_uniq", columns: ["message_id", "recipient_id"] }], references: { message_id: "messages" },
  },
  trust_events: {
    columns: { id: "uuid", user_id: "uuid", event_type: "text", source_type: "text", source_id: "text", category: "text", delta: "int", severity: "text", status: "text", metadata: "json", created_at: "timestamptz", updated_at: "timestamptz" },
    primaryKey: ["id"],
  },
  feature_flags: { columns: { flag: "text", enabled: "bool", description: "text" }, primaryKey: ["flag"] },
  events: { columns: { id: "uuid", host_id: "uuid", title: "text", chat_thread_id: "uuid" }, primaryKey: ["id"] },
  schema_migration_ledger: { columns: { filename: "text", checksum: "text" }, primaryKey: ["filename"] },
};

/** Columns every insert gets a value for when the caller names none. */
const NOW_COLUMNS = ["created_at", "updated_at", "joined_at"];

export interface StoreError { code: string; message: string; details?: string }
export type Row = Record<string, any>;
export interface Store {
  kind: "simulated-sqlite" | "postgresql";
  /** One statement, committed before it resolves. Rejects with a StoreError. */
  run(sql: string, params: unknown[]): Promise<Row[]>;
  placeholder(index: number, table: string, column: string): string;
  encode(table: string, column: string, value: unknown): unknown;
  decode(table: string, row: Row): Row;
  close(): Promise<void>;
}

export function ddl(dialect: "sqlite" | "postgresql"): string[] {
  const type = (t: ColumnType) => dialect === "postgresql"
    ? { uuid: "uuid", text: "text", timestamptz: "timestamptz", bool: "boolean", int: "integer", json: "jsonb" }[t]
    : { uuid: "TEXT", text: "TEXT", timestamptz: "TEXT", bool: "INTEGER", int: "INTEGER", json: "TEXT" }[t];
  const literal = (v: string | number | boolean) => typeof v === "string" ? `'${v}'` : typeof v === "boolean" ? (dialect === "sqlite" ? String(Number(v)) : String(v)) : String(v);
  const out: string[] = [];
  for (const [name, def] of Object.entries(TABLES)) {
    const cols = Object.entries(def.columns).map(([c, t]) => {
      const bits = [c, type(t)];
      if (def.required?.includes(c)) bits.push("NOT NULL");
      if (def.defaults && c in def.defaults) bits.push(`DEFAULT ${literal(def.defaults[c]!)}`);
      if (dialect === "postgresql" && NOW_COLUMNS.includes(c)) bits.push("DEFAULT now()");
      if (dialect === "postgresql" && c === "id") bits.push("DEFAULT gen_random_uuid()");
      if (def.references?.[c]) bits.push(`REFERENCES ${def.references[c]}(id) ON DELETE CASCADE`);
      return bits.join(" ");
    });
    out.push(`CREATE TABLE ${name} (${cols.join(", ")}, PRIMARY KEY (${def.primaryKey.join(", ")}))`);
    for (const u of def.unique ?? []) out.push(`CREATE UNIQUE INDEX ${u.name} ON ${name} (${u.columns.join(", ")})${u.where ? ` WHERE ${u.where}` : ""}`);
  }
  return out;
}

/** SIMULATED storage: a file, synchronous, one statement at a time. */
export function sqliteStore(file: string): Store {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
  if (!db.prepare("SELECT name FROM sqlite_master WHERE name='message_requests'").get()) for (const s of ddl("sqlite")) db.exec(s);
  // SQLite models the committed winner. PostgreSQL tests also check the pair lock.
  db.exec(`CREATE TRIGGER IF NOT EXISTS guard_unfinished_decline BEFORE UPDATE OF status ON message_requests
    WHEN OLD.status='accepted' AND NEW.status='declined' AND (OLD.responded_at IS NULL OR EXISTS (
      SELECT 1 FROM message_threads t
      JOIN message_thread_members a ON a.thread_id=t.id AND a.user_id=OLD.sender_id
      JOIN message_thread_members b ON b.thread_id=t.id AND b.user_id=OLD.recipient_id
      WHERE t.status='active' AND (t.thread_type='direct' OR t.thread_type IS NULL)
        AND ((a.left_at IS NULL AND b.left_at IS NULL)
             OR a.left_at>=OLD.responded_at OR b.left_at>=OLD.responded_at)
        AND NOT EXISTS (SELECT 1 FROM events WHERE chat_thread_id=t.id)
        AND NOT EXISTS (SELECT 1 FROM message_thread_members m
                        WHERE m.thread_id=t.id AND m.user_id NOT IN (OLD.sender_id,OLD.recipient_id))
    )) BEGIN SELECT RAISE(IGNORE); END;`);
  const typeOf = (t: string, c: string) => TABLES[t]?.columns[c];
  return {
    kind: "simulated-sqlite",
    async run(sql, params) {
      try { return db.prepare(sql).all(...(params as any[])).map((r) => ({ ...(r as Row) })); } catch (e) {
        const message = String((e as Error).message);
        const code = /UNIQUE constraint/.test(message) ? "23505" : /FOREIGN KEY/.test(message) ? "23503" : /NOT NULL/.test(message) ? "23502" : "XX000";
        throw { code, message } satisfies StoreError;
      }
    },
    placeholder: (i) => `?${i}`,
    encode(t, c, v) {
      if (v === null || v === undefined) return null;
      const type = typeOf(t, c);
      if (type === "timestamptz") return new Date(String(v)).toISOString();
      if (type === "bool") return v === true || v === "true" ? 1 : 0;
      if (type === "json") return JSON.stringify(v);
      if (type === "int") return Number(v);
      return String(v);
    },
    decode(t, row) {
      const out: Row = {};
      for (const [k, v] of Object.entries(row)) {
        const type = typeOf(t, k);
        // PostgREST spells an instant with an offset, never with "Z". A handler
        // that compared the two as strings must not be rescued by this store.
        out[k] = v === null ? null : type === "timestamptz" ? String(v).replace(/Z$/, "+00:00") : type === "bool" ? v === 1 : type === "json" ? JSON.parse(String(v)) : v;
      }
      return out;
    },
    async close() { db.close(); },
  };
}

// ── The request vocabulary PostgREST is asked in ─────────────────────────────

function splitTop(s: string): string[] {
  const out: string[] = []; let depth = 0, quoted = false, cur = "";
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (ch === "," && depth === 0 && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

class Unmodelled extends Error {}
const COMPARE: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

class Where {
  readonly params: unknown[] = [];
  constructor(private store: Store, private table: string) {}
  bind(col: string, v: unknown): string {
    this.params.push(this.store.encode(this.table, col, v));
    return this.store.placeholder(this.params.length, this.table, col);
  }
  private col(c: string): string {
    if (!TABLES[this.table]!.columns[c]) throw new Unmodelled(`column ${this.table}.${c}`);
    return c;
  }
  condition(col: string, expr: string): string {
    const not = expr.startsWith("not.");
    const body = not ? expr.slice(4) : expr;
    const dot = body.indexOf(".");
    const op = body.slice(0, dot), value = body.slice(dot + 1);
    let sql: string;
    if (op in COMPARE) sql = `${this.col(col)} ${COMPARE[op]} ${this.bind(col, value)}`;
    else if (op === "is") sql = value === "null" ? `${this.col(col)} IS NULL` : `${this.col(col)} = ${this.bind(col, value === "true")}`;
    else if (op === "in") {
      const values = splitTop(value.replace(/^\(|\)$/g, "")).map((v) => v.replace(/^"|"$/g, ""));
      sql = values.length ? `${this.col(col)} IN (${values.map((v) => this.bind(col, v)).join(",")})` : "1=0";
    } else throw new Unmodelled(`operator ${op}`);
    return not ? `NOT (${sql})` : sql;
  }
  group(kind: "and" | "or", list: string): string {
    const parts = splitTop(list.replace(/^\(|\)$/g, "")).map((part) => {
      const nested = part.match(/^(and|or)(\(.*\))$/);
      if (nested) return this.group(nested[1] as "and" | "or", nested[2]!);
      const dot = part.indexOf(".");
      return this.condition(part.slice(0, dot), part.slice(dot + 1));
    });
    return `(${parts.join(kind === "or" ? " OR " : " AND ")})`;
  }
  from(q: URLSearchParams): string {
    const parts: string[] = [];
    for (const [k, v] of q) {
      if (["select", "order", "limit", "offset", "columns", "on_conflict"].includes(k)) continue;
      parts.push(k === "or" || k === "and" ? this.group(k, v) : this.condition(k, v));
    }
    return parts.length ? ` WHERE ${parts.join(" AND ")}` : "";
  }
}

// ── Statements, labels and the scheduler ─────────────────────────────────────

export interface Op {
  seq: number;
  /** Which API process sent it (its service key is its name). */
  worker: string;
  method: string;
  table: string;
  write: boolean;
  /** What the statement is FOR in an accept — the name a schedule is written in. */
  label: string;
  body: any;
  query: URLSearchParams;
}
export interface Fault { drop?: true; error?: { status: number; code: string; message: string } }
type Hook = (op: Op) => Promise<Fault | void> | Fault | void;

function labelOf(method: string, table: string, body: any, q: URLSearchParams): string {
  const key = `${method} ${table}`;
  if (key === "PATCH message_requests") {
    if (body?.status === "pending") return "request:restore";
    if (body?.status === undefined) return "request:hold";
    if (body?.status !== "accepted") return `request:${body?.status}`;
    return q.get("status") === "eq.pending" ? "request:accept" : "request:resume";
  }
  if (key === "PATCH message_thread_members") return body?.left_at === null ? "members:rejoin" : "members:leave";
  if (method === "POST" && table === "trust_events") return "trust:award";
  const names: Record<string, string> = {
    "POST message_threads": "thread:create", "DELETE message_threads": "thread:cleanup", "PATCH message_threads": "thread:activity",
    "POST message_thread_members": "members:create", "POST messages": "preview:insert",
    "POST rpc/telegraph_request_introduction": "preview:insert",
    "POST rpc/telegraph_rejoin_accepted_pair": "members:rejoin",
  };
  return names[key] ?? `${method === "GET" ? "read" : method.toLowerCase()}:${table}`;
}

export interface Gateway {
  url: string;
  store: Store;
  ops: Op[];
  /** Tables asked for that this gateway does not store; a GET answers []. */
  unmodelled: Set<string>;
  before: Hook | null;
  after: Hook | null;
  /** PostgREST's db-max-rows. Supabase ships 1000. */
  maxRows: number;
  users: Map<string, string>;
  /** How long the next sign-in checks wait for their answer, in milliseconds. */
  signInDelays: number[];
  rows(table: string, where?: Row): Promise<Row[]>;
  insert(table: string, ...rows: Row[]): Promise<void>;
  sql(text: string, ...params: unknown[]): Promise<Row[]>;
  close(): Promise<void>;
}

export async function startGateway(store: Store): Promise<Gateway> {
  const sockets = new Set<Socket>();
  let seq = 0;

  async function insertRows(table: string, input: Row[], onConflict?: { columns: string[]; ignore: boolean }): Promise<Row[]> {
    const def = TABLES[table]!;
    const rows = input.map((r) => {
      const row: Row = { ...r };
      if ("id" in def.columns && row.id === undefined) row.id = randomUUID();
      for (const c of NOW_COLUMNS) if (c in def.columns && row[c] === undefined) row[c] = new Date().toISOString();
      return row;
    });
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    for (const c of cols) if (!def.columns[c]) throw { code: "PGRST204", message: `Could not find the '${c}' column of '${table}'` } satisfies StoreError;
    const params: unknown[] = [];
    const tuples = rows.map((r) => `(${cols.map((c) => {
      const v = r[c] === undefined ? def.defaults?.[c] ?? null : r[c];
      params.push(store.encode(table, c, v));
      return store.placeholder(params.length, table, c);
    }).join(",")})`);
    const conflict = !onConflict ? "" : onConflict.ignore
      ? ` ON CONFLICT (${onConflict.columns.join(",")}) DO NOTHING`
      : ` ON CONFLICT (${onConflict.columns.join(",")}) DO UPDATE SET ${cols.filter((c) => !onConflict.columns.includes(c)).map((c) => `${c}=excluded.${c}`).join(",")}`;
    return (await store.run(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${tuples.join(",")}${conflict} RETURNING *`, params)).map((r) => store.decode(table, r));
  }

  async function project(table: string, rows: Row[], select: string | null): Promise<Row[]> {
    if (!select || select === "*") return rows;
    const items = splitTop(select.replace(/\s+/g, ""));
    const out = rows.map((): Row => ({}));
    for (const item of items) {
      const embed = item.match(/^([a-z_]+)(?:![a-z_]+)?\((.*)\)$/);
      if (embed) {
        const child = embed[1]!;
        const link = Object.entries(TABLES[child]?.references ?? {}).find(([, parent]) => parent === table)?.[0];
        if (!link) throw new Unmodelled(`embed ${item}`);
        for (const [i, r] of rows.entries()) {
          const w = new Where(store, child);
          const found = await store.run(`SELECT * FROM ${child} WHERE ${w.condition(link, `eq.${r.id}`)}`, w.params);
          out[i]![child] = await project(child, found.map((f) => store.decode(child, f)), embed[2]!);
        }
        continue;
      }
      if (item === "*") { rows.forEach((r, i) => Object.assign(out[i]!, r)); continue; }
      if (!TABLES[table]!.columns[item]) throw { code: "42703", message: `column ${table}.${item} does not exist` } satisfies StoreError;
      rows.forEach((r, i) => { out[i]![item] = r[item]; });
    }
    return out;
  }

  async function statement(op: Op, prefer: string): Promise<{ rows: Row[]; total: number }> {
    const { table, method, query: q } = op;
    const where = new Where(store, table);
    if (method === "POST") {
      const conflict = q.get("on_conflict") ?? (/resolution=/.test(prefer) ? TABLES[table]!.primaryKey.join(",") : null);
      const rows = await insertRows(table, Array.isArray(op.body) ? op.body : [op.body], conflict ? { columns: conflict.split(","), ignore: /ignore-duplicates/.test(prefer) } : undefined);
      return { rows, total: rows.length };
    }
    if (method === "PATCH") {
      const set = Object.keys(op.body).map((c) => {
        if (!TABLES[table]!.columns[c]) throw { code: "PGRST204", message: `Could not find the '${c}' column of '${table}'` } satisfies StoreError;
        return `${c}=${where.bind(c, op.body[c])}`;
      });
      const rows = await store.run(`UPDATE ${table} SET ${set.join(",")}${where.from(q)} RETURNING *`, where.params);
      return { rows: rows.map((r) => store.decode(table, r)), total: rows.length };
    }
    if (method === "DELETE") {
      const rows = await store.run(`DELETE FROM ${table}${where.from(q)} RETURNING *`, where.params);
      return { rows: rows.map((r) => store.decode(table, r)), total: rows.length };
    }
    const order = (q.get("order") ?? "").split(",").filter(Boolean).map((o) => {
      const [c, ...mods] = o.split(".");
      return `${c} ${mods.includes("desc") ? "DESC" : "ASC"}`;
    });
    const filter = where.from(q);
    const all = await store.run(`SELECT * FROM ${table}${filter}${order.length ? ` ORDER BY ${order.join(",")}` : ""}`, where.params);
    const offset = Number(q.get("offset") ?? 0);
    const limit = Math.min(q.has("limit") ? Number(q.get("limit")) : Infinity, gateway.maxRows);
    return { rows: all.slice(offset, offset + limit).map((r) => store.decode(table, r)), total: all.length };
  }

  const server = http.createServer(async (req, res) => {
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://gateway");
      if (url.pathname === "/auth/v1/user") {
        const delay = gateway.signInDelays.shift();
        if (delay) await new Promise((r) => setTimeout(r, delay));
        const id = gateway.users.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
        answer(id ? 200 : 401, id ? { id, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" } : { message: "invalid token" });
        return;
      }
      const table = url.pathname.replace(/^\/rest\/v1\//, "");
      let raw = "";
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : null;
      const method = req.method ?? "GET";
      const op: Op = {
        seq: ++seq, worker: String(req.headers.apikey ?? "?"), method, table, body, query: url.searchParams,
        write: method !== "GET" && method !== "HEAD", label: labelOf(method, table, body, url.searchParams),
      };
      gateway.ops.push(op);
      const faulted = (f: Fault | void): boolean => {
        if (!f) return false;
        if (f.drop) { req.socket.destroy(); return true; }
        if (f.error) { answer(f.error.status, { code: f.error.code, message: f.error.message, details: null, hint: null }); return true; }
        return false;
      };
      if (faulted(await gateway.before?.(op))) return;
      if (table === "rpc/telegraph_rejoin_accepted_pair" && method === "POST") {
        const { p_request, p_thread, p_sender, p_recipient, p_decided, p_lease } = body;
        const args = [p_request, p_thread, p_sender, p_recipient, p_decided, p_lease];
        try {
          let outcome = "changed";
          if (store.kind === "postgresql") {
            const rows = await store.run("SELECT telegraph_rejoin_accepted_pair($1,$2,$3,$4,$5,$6) AS result", args);
            outcome = rows[0]!.result;
          } else {
            // SQLite simulates the committed outcomes for schedules. Only PostgreSQL exercises the locks.
            const request = (await gateway.rows("message_requests", { id: p_request }))[0];
            const members = await gateway.rows("message_thread_members", { thread_id: p_thread });
            if (request?.status === "accepted" && request.sender_id === p_sender && request.recipient_id === p_recipient &&
                Date.parse(request.responded_at) === Date.parse(p_decided) && Date.parse(request.updated_at) === Date.parse(p_lease) &&
                members.length === 2 && [p_sender, p_recipient].every(id => members.some(m => m.user_id === id))) {
              if (members.some(m => m.left_at && Date.parse(m.left_at) >= Date.parse(p_decided))) outcome = "departed";
              else if ((await gateway.rows("blocks")).some(b => [p_sender,p_recipient].includes(b.blocker_id) &&
                  [p_sender,p_recipient].includes(b.blocked_id))) outcome = "blocked";
              else if (!(await gateway.rows("message_requests")).some(r => [p_sender,p_recipient].includes(r.sender_id) &&
                  [p_sender,p_recipient].includes(r.recipient_id) && ["declined","cancelled"].includes(r.status) &&
                  (!r.responded_at || Date.parse(r.responded_at) >= Date.parse(p_decided)))) {
                await store.run("UPDATE message_thread_members SET left_at=NULL WHERE thread_id=?", [p_thread]);
                await store.run("UPDATE message_requests SET updated_at=? WHERE id=?", [new Date(Date.parse(p_lease)+1).toISOString(), p_request]);
                outcome = "ready";
              }
            }
          }
          if (!faulted(await gateway.after?.(op))) answer(200, outcome);
        } catch (e) {
          if (e instanceof Error) throw e;
          const err = e as StoreError;
          answer(400, { code: err.code, message: err.message });
        }
        return;
      }
      if (op.label === "preview:insert" && table === "rpc/telegraph_request_introduction") {
        try {
          const {p_request, p_thread, p_decided, p_sender, p_recipient, p_message, p_body} = body;
          let outcome: string;
          if (store.kind === "postgresql") {
            const rows = await store.run("SELECT telegraph_request_introduction($1,$2,$3,$4,$5,$6,$7) AS result",
              [p_request, p_thread, p_decided, p_sender, p_recipient, p_message, p_body]);
            outcome = rows[0]!.result;
          } else {
            // Only model durability and idempotence here. The PostgreSQL suite
            // exercises the actual guard, concurrent transactions and grants.
            const rows = await store.run("INSERT INTO messages(id,thread_id,sender_id,body,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id",
              [p_message, p_thread, p_sender, p_body, new Date(p_decided).toISOString()]);
            outcome = rows.length ? "written" : "already";
          }
          if (!faulted(await gateway.after?.(op))) answer(200, outcome);
        } catch (e) {
          if (e instanceof Error) throw e;
          const err = e as StoreError;
          answer(400, { code: err.code, message: err.message, details: err.details ?? null, hint: null });
        }
        return;
      }
      if (!TABLES[table]) {
        gateway.unmodelled.add(table);
        if (table.startsWith("rpc/")) { answer(404, { code: "PGRST202", message: `Could not find the function ${table}` }); return; }
        answer(op.write ? 201 : 200, op.write && !/return=representation/.test(String(req.headers.prefer)) ? undefined : [], { "content-range": "*/0" });
        return;
      }
      const prefer = String(req.headers.prefer ?? "");
      let result: { rows: Row[]; total: number };
      try { result = await statement(op, prefer); } catch (e) {
        if (e instanceof Unmodelled || e instanceof Error) throw e;
        const err = e as StoreError;
        answer(err.code === "23505" || err.code === "23503" ? 409 : 400, { code: err.code, message: err.message, details: err.details ?? null, hint: null });
        return;
      }
      if (faulted(await gateway.after?.(op))) return;
      const range = { "content-range": `${result.rows.length ? `0-${result.rows.length - 1}` : "*"}/${/count=exact/.test(prefer) ? result.total : "*"}` };
      if (op.write && !/return=representation/.test(prefer)) { answer(method === "POST" ? 201 : 204, undefined, range); return; }
      const rows = await project(table, result.rows, url.searchParams.get("select"));
      if (String(req.headers.accept ?? "").includes("vnd.pgrst.object")) {
        if (rows.length !== 1) { answer(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${rows.length} rows`, hint: null }); return; }
        answer(method === "POST" ? 201 : 200, rows[0], range); return;
      }
      if (method === "HEAD") { res.writeHead(200, range); res.end(); return; }
      answer(method === "POST" ? 201 : 200, rows, range);
    } catch (e) {
      answer(501, { code: "GATEWAY", message: `acceptRecoveryGateway does not model this: ${String((e as Error).message ?? e)}` });
    }
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

  const gateway: Gateway = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    store, ops: [], unmodelled: new Set(), before: null, after: null, maxRows: 1000, users: new Map(), signInDelays: [],
    async rows(table, where = {}) {
      const w = new Where(store, table);
      const cond = Object.entries(where).map(([c, v]) => v === null ? w.condition(c, "is.null") : w.condition(c, `eq.${v}`));
      return (await store.run(`SELECT * FROM ${table}${cond.length ? ` WHERE ${cond.join(" AND ")}` : ""}`, w.params)).map((r) => store.decode(table, r));
    },
    async insert(table, ...rows) { if (rows.length) await insertRows(table, rows); },
    sql: (text, ...params) => store.run(text, params),
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await store.close();
    },
  };
  return gateway;
}

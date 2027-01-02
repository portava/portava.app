/**
 * acceptRecoveryWorld — people, requests, API processes and the questions the
 * message-request interruption suites ask about them. Not a test file.
 *
 * Every id and name is synthetic. A world owns one store, one gateway and the
 * processes it started; `close` ends all of them.
 */
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { sqliteStore, startGateway, type Fault, type Gateway, type Op, type Row, type Store } from "./acceptRecoveryGateway.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Which copy of the routes the processes load. The lab points this at the frozen snapshot to record a failure. */
const SOURCE_ROOT = process.env["LAB_SOURCE_ROOT"] ?? path.resolve(HERE, "../..");

export const ANA = "a1a1a1a1-0000-4000-8000-000000000001";   // sends the request
export const BEN = "b2b2b2b2-0000-4000-8000-000000000002";   // receives it
export const CLEO = "c3c3c3c3-0000-4000-8000-000000000003";  // nobody's counterpart
export const REQUEST = "d4d4d4d4-0000-4000-8000-000000000004";
export const REVERSED = "e5e5e5e5-0000-4000-8000-000000000005";
export const OLD_THREAD = "f6f6f6f6-0000-4000-8000-000000000006";
export const PREVIEW = "Hi Ben, Ana here. Are you still doing the night market walk?";

export interface Reply { status: number; body: any; lost?: true }
export interface Api {
  name: string;
  port: number;
  call(who: string, method: string, path: string, body?: unknown): Promise<Reply>;
  accept(who?: string, request?: string): Promise<Reply>;
  kill(): Promise<void>;
  advance(ms: number): Promise<void>;
  /** Hand this process an event another worker broadcast. */
  deliver(to: string[], event: Record<string, unknown>): Promise<void>;
  /** Close this person's streams on this process, as a revocation does. */
  terminate(who: string): Promise<void>;
}

export interface World {
  gw: Gateway;
  api(opts?: { clockOffsetMs?: number }): Promise<Api>;
  journal(): any[];
  /** Waits until no statement has arrived for a while: post-response work is done. */
  settle(): Promise<void>;
  picture(): Promise<Picture>;
  close(): Promise<void>;
}

export interface Picture {
  request: string;
  reversed: string | null;
  /** Direct threads naming both people, with how many of the two are active. */
  conversations: Array<{ id: string; active: number; messages: string[] }>;
  /** Direct threads nobody belongs to. Invisible to everyone, and litter. */
  empty: number;
  trust: number;
  accepted: number;
}

let workers = 0;

/** Simulated storage, unless LAB_PG names a disposable PostgreSQL (acceptRecoveryPostgres.ts). */
async function defaultStore(dir: string): Promise<Store> {
  if (!process.env["LAB_PG"]) return sqliteStore(path.join(dir, "store.sqlite"));
  const store = await (await import("./acceptRecoveryPostgres.ts")).openPostgres();
  for (const role of ["anon", "authenticated", "service_role"]) {
    await store.pool.query(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
  }
  const migration = readFileSync(path.join(HERE, "../../migrations/4352_telegraph_direct_conversations.sql"), "utf8");
  await store.pool.query(migration.replaceAll("public.", `${store.schema}.`));
  const rejoin = readFileSync(path.join(HERE, "../../../../../docs/qualification/device-six/357/up.sql"), "utf8");
  await store.pool.query(rejoin.replaceAll("public.", `${store.schema}.`));
  return store;
}

/** Reproduce a history that was legal before 4352 in this test's isolated schema. */
export async function seedLegacyHistory(w: World, seed: () => Promise<void>) {
  if (w.gw.store.kind !== "postgresql") return seed();
  const { pool, schema } = w.gw.store as import("./acceptRecoveryPostgres.ts").PostgresStore;
  const replay = (file: string) => pool.query(readFileSync(path.join(HERE, file), "utf8").replaceAll("public.", `${schema}.`));
  await replay("../../../../../docs/qualification/device-six/357/down.sql");
  await replay("../../../../../db/rollback/2026-12-16-4352-telegraph-direct-conversations-rollback.sql");
  await seed();
  await replay("../../migrations/4352_telegraph_direct_conversations.sql");
  await replay("../../../../../docs/qualification/device-six/357/up.sql");
  // The rollback also takes the receipt, and only the migration runner writes one:
  // without it the server refuses the introduction as a missing migration.
  await w.gw.insert("schema_migration_ledger", ...receipts("4352_"));
}

/** What the migration runner records for these files. */
const receipts = (...prefixes: string[]) => migrationContracts
  .filter(([file]) => prefixes.some((prefix) => file.startsWith(prefix))).map(([filename, checksum]) => ({ filename, checksum }));

export async function makeWorld(open: (dir: string) => Store | Promise<Store> = defaultStore): Promise<World> {
  const dir = mkdtempSync(path.join(process.env["TMPDIR"] ?? tmpdir(), "accept-recovery-"));
  const journalFile = path.join(dir, "journal.jsonl");
  writeFileSync(journalFile, "");
  const gw = await startGateway(await open(dir));
  const children = new Set<ChildProcess>();
  const readJournal = () => readFileSync(journalFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

  for (const [id, handle] of [[ANA, "ana"], [BEN, "ben"], [CLEO, "cleo"]] as const) {
    gw.users.set(`token-${id}`, id);
    await gw.insert("profiles", { id, handle, name: handle, preferred_language: "en", preferred_message_language: "en" });
  }
  await gw.insert("feature_flags", { flag: "trust_engine_enabled", enabled: true });
  // lib/capability/v2SchemaCapability.ts refuses a write naming a column whose
  // migration the ledger does not record. Leaving a conversation names 4329's.
  await gw.insert("schema_migration_ledger", ...receipts("4329_", "4352_"));
  await gw.insert("message_requests", { id: REQUEST, sender_id: ANA, recipient_id: BEN, preview_text: PREVIEW, created_at: "2026-12-01T09:00:00.000Z" });

  return {
    gw,
    async api(opts = {}) {
      const name = `api-${++workers}`;
      const child = fork(path.join(HERE, "acceptRecoveryWorker.ts"), [], {
        execArgv: ["--import", "tsx/esm"],
        // Named one by one: nothing of the parent's environment reaches the routes.
        env: {
          PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? dir, TMPDIR: process.env["TMPDIR"] ?? dir,
          SUPABASE_URL: gw.url, SUPABASE_SERVICE_ROLE_KEY: name, EVENT_MENU_RANKING_MODE: "shadow", LOG_LEVEL: "silent", NODE_ENV: "test",
          LAB_JOURNAL: journalFile, LAB_SOURCE_ROOT: SOURCE_ROOT, LAB_CLOCK_OFFSET_MS: String(opts.clockOffsetMs ?? 0),
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      children.add(child);
      let stderr = "";
      child.stderr!.on("data", (d) => { stderr += d; });
      const exited = new Promise<void>((resolve) => child.once("exit", () => { children.delete(child); resolve(); }));
      const port = await new Promise<number>((resolve, reject) => {
        child.once("message", (m: any) => resolve(m.port));
        child.once("exit", (code) => reject(new Error(`worker exited ${code} before listening: ${stderr}`)));
      });
      const call: Api["call"] = (who, method, route, body) => new Promise((resolve) => {
        const r = http.request({ host: "127.0.0.1", port, method, path: `/api${route}`, agent: false, headers: { authorization: `Bearer token-${who}`, "content-type": "application/json" } }, (res) => {
          let raw = "";
          res.on("data", (c) => { raw += c; });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : null }));
          res.on("error", () => resolve({ status: 0, body: null, lost: true }));
        });
        r.on("error", () => resolve({ status: 0, body: null, lost: true }));
        r.end(body === undefined ? undefined : JSON.stringify(body));
      });
      // The first sign-in check of a process also loads the client, and the product
      // gives every check four seconds. A process takes requests only once a check
      // has been answered. The unknown person is refused before any statement.
      for (const from = performance.now(); ;) {
        const { status } = await call("nobody", "GET", "/me/message-requests");
        if (status === 401) break;
        if (performance.now() - from > 60_000) throw new Error(`${name} never checked a sign-in (${status}): ${stderr}`);
      }
      const tell = (message: Record<string, unknown>) => new Promise<void>((resolve) => { child.once("message", () => resolve()); child.send(message); });
      return {
        name, port, call,
        accept: (who = BEN, request = REQUEST) => call(who, "POST", `/message-requests/${request}/accept`),
        async kill() { child.kill("SIGKILL"); await exited; },
        advance: (ms) => tell({ advanceMs: ms }),
        deliver: (to, event) => tell({ deliver: { to, event } }),
        terminate: (who) => tell({ terminate: who }),
      };
    },
    journal: readJournal,
    async settle() {
      let seen = -1;
      for (let quiet = 0; quiet < 16;) { // 400 ms with no statement: a busy machine needs it
        await new Promise((r) => setTimeout(r, 25));
        if (gw.ops.length === seen) quiet++; else { quiet = 0; seen = gw.ops.length; }
      }
    },
    async picture() {
      const requests = await gw.rows("message_requests");
      const threads = await gw.rows("message_threads");
      const members = await gw.rows("message_thread_members");
      const messages = await gw.rows("messages");
      const of = (id: string) => members.filter((m) => m.thread_id === id);
      const pair = threads.filter((t) => [ANA, BEN].every((u) => of(t.id).some((m) => m.user_id === u)));
      return {
        request: requests.find((r) => r.id === REQUEST)?.status,
        reversed: requests.find((r) => r.id === REVERSED)?.status ?? null,
        conversations: pair.map((t) => ({ id: t.id, active: of(t.id).filter((m) => m.left_at === null).length, messages: messages.filter((m) => m.thread_id === t.id).map((m) => m.body) })),
        empty: threads.filter((t) => of(t.id).length === 0).length,
        trust: (await gw.rows("trust_events")).length,
        accepted: readJournal().filter((e) => e.kind === "event" && e.type === "request.accepted").length,
      };
    },
    async close() {
      for (const c of children) { const gone = new Promise((r) => c.once("exit", r)); c.kill("SIGKILL"); await gone; }
      await gw.close();
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** An old direct conversation between the two, with each side's departure. */
export async function oldConversation(w: World, left: { ana?: string | null; ben?: string | null; archived?: string | null } = {}): Promise<void> {
  const at = "2026-10-01T00:00:00.000Z";
  await w.gw.insert("message_threads", { id: OLD_THREAD, created_at: at, updated_at: at, last_message_at: at });
  await w.gw.insert("message_thread_members",
    { thread_id: OLD_THREAD, user_id: ANA, joined_at: at, left_at: left.ana ?? null, archived_at: left.archived ?? null },
    { thread_id: OLD_THREAD, user_id: BEN, joined_at: at, left_at: left.ben ?? null, archived_at: left.archived ?? null });
  await w.gw.insert("messages", { thread_id: OLD_THREAD, sender_id: ANA, body: "an older message", created_at: at });
}

// ── Schedules ────────────────────────────────────────────────────────────────

/** The n-th statement with this label, from any process. */
export function nth(label: string, n = 1): (op: Op) => boolean {
  let seen = 0;
  return (op) => op.label === label && ++seen === n;
}

/** Kill `api` the moment `match` is stored and before its caller hears. */
export function killAfter(w: World, api: Api, match: (op: Op) => boolean): void {
  w.gw.after = async (op): Promise<Fault | void> => { if (match(op)) { await api.kill(); return { drop: true }; } return undefined; };
}
/** Kill `api` when `match` arrives, with nothing stored. */
export function killBefore(w: World, api: Api, match: (op: Op) => boolean): void {
  w.gw.before = async (op): Promise<Fault | void> => { if (match(op)) { await api.kill(); return { drop: true }; } return undefined; };
}
/** Close the connection on `match`: after it is stored, or before. */
export function loseReply(w: World, match: (op: Op) => boolean, stored: boolean): void {
  const hook = (op: Op): Fault | void => { if (match(op)) return { drop: true }; };
  if (stored) w.gw.after = hook; else w.gw.before = hook;
}

/** A point a schedule stops one statement at, and lets go from. */
export function gate(): { reached: Promise<void>; arrive(): Promise<void>; open(): void } {
  let reach!: () => void, release!: () => void;
  const reached = new Promise<void>((r) => { reach = r; });
  const opened = new Promise<void>((r) => { release = r; });
  return { reached, arrive: () => { reach(); return opened; }, open: release };
}

export const PAST_LEASE_MS = 10 * 60_000;
export type { Fault, Op, Row };

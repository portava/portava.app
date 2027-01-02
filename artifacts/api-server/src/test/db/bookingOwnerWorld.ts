/**
 * bookingOwnerWorld — a throwaway copy of the migrated database, several real
 * PostgreSQL sessions and the fault points the booking-owner recovery suites
 * use (bookingOwnerRoam.db.test.ts, bookingOwnerBuddy.db.test.ts). Not a test file.
 *
 * Every id, person and booking is synthetic. A world owns one database cloned
 * from LOCAL_DB_URL and drops it in `close`; nothing reaches another suite.
 *
 * What is real: the installed SQL owners (roam_coordinate, roam_core_*,
 * roam_trip_action, roam_admission_command, rab_owner_*), their locks, grants
 * and triggers, and the production worker and transport client
 * (server/trips/roamCoordinator.ts, services/roam/TripsCoordination.ts).
 * What is simulated: the HTTP route in front of roam_coordinate (a loopback
 * server here makes the same single call routes/roamOutings.ts makes and maps
 * refusals the same way) and the passage of a 30 second lease.
 *
 * Death is not simulated. A database session dies by pg_terminate_backend, a
 * worker by SIGKILL of its process, and a lost reply is a connection ended
 * after the commit and before the answer.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";

import { LOCAL_DB_URL, exec, useDatabase } from "./localDb.ts";

type Json = Record<string, any>;
export type Session = Awaited<ReturnType<World["session"]>>;
export type World = Awaited<ReturnType<typeof bookingOwnerWorld>>;

/** `on`: another world's database to work on instead of a copy of its own. That world drops it. */
export async function bookingOwnerWorld(label: string, on?: string) {
  const name = on ?? `booking_owner_${label}_${process.pid}_${randomUUID().slice(0, 8)}`;
  const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const template = new URL(LOCAL_DB_URL).pathname.slice(1);
  const admin = (sql: string, timeoutMs = 60_000) => { useDatabase(urlFor("postgres")); try { exec(sql, { timeoutMs }); } finally { useDatabase(urlFor(name)); } };
  // A template cannot be copied while another connection uses it. Those are short.
  for (let n = 0; !on; n++) {
    // Copying the entire template can take longer than a normal query on busy
    // disks. A client timeout can leave a completed clone without its owner.
    try { admin(`CREATE DATABASE ${name} TEMPLATE ${template}`, 180_000); break; }
    catch (e) { if (n === 100 || !/being accessed by other users/.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
  const open: pg.Client[] = [];
  const servers: http.Server[] = [];

  const kept = new Set<pg.Client>();
  /** One PostgreSQL session. `keep` marks one that lives as long as the world; the rest end at `sweep`. */
  async function session(role: "service_role" | "owner" = "service_role", keep = false) {
    const client = new pg.Client({ connectionString: urlFor(name) });
    // A session this suite terminates on purpose reports it here, not as a crash.
    client.on("error", () => {});
    await client.connect();
    open.push(client);
    if (keep) kept.add(client);
    await client.query("SET TIME ZONE 'UTC'");
    if (role === "service_role") await client.query("SET ROLE service_role");
    const pid = Number((await client.query("SELECT pg_backend_pid() pid")).rows[0].pid);
    const all = async <T = Json>(sql: string, args: unknown[] = []) => (await client.query(sql, args)).rows as T[];
    const one = async <T = any>(sql: string, args: unknown[] = []) => {
      const row = (await all(sql, args))[0];
      return (row === undefined ? undefined : Object.values(row as object)[0]) as T;
    };
    /** A SQL function by named arguments, the way a PostgREST rpc reaches it. */
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      assert.match(fn, /^[a-z_]+$/);
      const keys = Object.keys(args);
      for (const k of keys) assert.match(k, /^[a-z_]+$/);
      const values = keys.map((k) => { const v = args[k]; return v !== null && typeof v === "object" ? JSON.stringify(v) : v; });
      return one(`SELECT public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) v`, values);
    };
    return { client, pid, all, one, rpc, end: async () => { const at = open.indexOf(client); if (at >= 0) open.splice(at, 1); await client.end().catch(() => {}); } };
  }

  const root = await session("owner", true);
  // Activity is read from a session that never opens a transaction: inside one,
  // pg_stat_activity is a snapshot and a later waiter would never appear.
  const watch = await session("owner", true);

  /** Take a lock in a transaction of its own and keep it until `release`. */
  async function hold(sql: string, args: unknown[] = []) {
    const s = await session("owner");
    await s.all("BEGIN");
    const rows = await s.all(sql, args);
    return { rows, release: async () => { await s.all("ROLLBACK"); await s.end(); } };
  }

  /** One reading in which every one of these sessions is waiting for a lock: they overlap, none has run ahead. */
  async function waitingTogether(...pids: number[]) {
    for (const pid of pids) await waitingOnLock(pid);
    assert.equal(await watch.one("SELECT count(*)::int FROM pg_stat_activity WHERE pid=ANY($1::int[]) AND wait_event_type='Lock'", [pids]), pids.length,
      "every session is still waiting in the same reading");
  }

  /** Wait until `pid` is waiting for a lock: the explicit synchronization point of a schedule. */
  async function waitingOnLock(pid: number) {
    for (let n = 0; n < 400; n++) {
      if (await watch.one("SELECT wait_event_type='Lock' FROM pg_stat_activity WHERE pid=$1", [pid])) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    const seen = await watch.all("SELECT state,wait_event_type,wait_event,left(query,120) query FROM pg_stat_activity WHERE pid=$1", [pid]);
    assert.fail(`session ${pid} never reached its lock: ${JSON.stringify(seen)}`);
  }
  /** End a session where it stands, as a killed process does. Its open transaction rolls back. */
  async function kill(pid: number) {
    assert.equal(await watch.one("SELECT pg_terminate_backend($1)", [pid]), true);
    for (let n = 0; n < 400; n++) {
      if (!(await watch.one("SELECT count(*)::int FROM pg_stat_activity WHERE pid=$1", [pid]))) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`session ${pid} survived`);
  }

  /**
   * A reply lost to a dead connection. The statement runs to its commit on `s`,
   * and that session is then ended before it can answer: its caller gets a
   * broken connection, and whatever it wrote is durable. `s` is not usable afterwards.
   */
  async function replyLost(s: { client: pg.Client; pid: number }, sql: string, args: unknown[] = []) {
    const literal = (v: unknown) => v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${(typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`;
    const text = sql.replace(/\$(\d+)/g, (_m, n) => literal(args[Number(n) - 1]));
    let failed: unknown = null;
    const run = s.client.query(`BEGIN; ${text}; COMMIT; SELECT pg_sleep(600)`);
    run.catch((err) => { failed = err; });
    for (let n = 0; ; n++) {
      if (await watch.one("SELECT wait_event='PgSleep' FROM pg_stat_activity WHERE pid=$1", [s.pid])) break;
      if (failed || n === 400) assert.fail(`the statement did not commit: ${String(failed ?? "timed out")}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    await kill(s.pid);
    await assert.rejects(run, "the caller hears a broken connection, not an answer");
  }

  /**
   * A loopback owner endpoint. `handle` makes the owner's call and returns its
   * JSON; `{error}` becomes 403/404/409 exactly as routes/roamOutings.ts answers.
   * `fault` decides, per request, whether the reply is lost after the owner
   * committed ("after"), never delivered ("before"), or held at a gate.
   */
  async function ownerEndpoint(handle: (path: string, body: Json, bearer: string) => Promise<Json | null>) {
    type Fault = { drop?: "before" | "after"; hold?: Promise<void> } | void;
    const state: { fault: (path: string, body: Json) => Fault | Promise<Fault>; calls: Array<{ path: string; body: Json; status: number | "lost" | "undelivered"; data: Json | null }> } =
      { fault: () => undefined, calls: [] };
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => { void (async () => {
        const body = JSON.parse(raw || "{}") as Json, path = req.url ?? "";
        const bearer = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
        try {
          const fault = (await state.fault(path, body)) ?? {};
          if (fault.drop === "before") { state.calls.push({ path, body, status: "undelivered", data: null }); req.socket.destroy(); return; }
          if (fault.hold) await fault.hold;
          const data = await handle(path, body, bearer);
          if (fault.drop === "after") { state.calls.push({ path, body, status: "lost", data }); req.socket.destroy(); return; }
          const status = !data ? 500 : data.error ? (data.error === "not_found" ? 404 : data.error === "forbidden" ? 403 : 409) : 200;
          state.calls.push({ path, body, status, data });
          res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data ?? { error: "db_error" }));
        } catch (err) {
          state.calls.push({ path, body, status: 500, data: { thrown: String(err) } });
          if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "db_error" }));
        }
      })(); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state };
  }

  return {
    name, session, root, hold, waitingOnLock, waitingTogether, kill, replyLost, ownerEndpoint, url: urlFor(name),
    /** End every session a test opened, and with them any lock a failed test still held. */
    async sweep() {
      const ended = open.filter((c) => !kept.has(c));
      for (const c of ended) open.splice(open.indexOf(c), 1);
      await Promise.allSettled(ended.map((c) => c.end()));
    },
    /** Run a reviewed SQL file (a rollback or its reapply) in this world only. */
    async script(sql: string) { await root.client.query(sql); },
    async close() {
      for (const s of servers) { s.closeAllConnections?.(); await new Promise((r) => s.close(() => r(null))); }
      await Promise.allSettled(open.map((c) => c.end()));
      if (on) return;
      admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`, 180_000); // it waits for a checkpoint: as slow as the copy
      useDatabase(null);
    },
  };
}

/** A point one statement stops at, and is let go from. */
export function gate() {
  let release!: () => void;
  const opened = new Promise<void>((r) => { release = r; });
  return { opened, open: release };
}

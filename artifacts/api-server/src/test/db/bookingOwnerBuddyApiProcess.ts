/**
 * One API process for bookingOwnerBuddyWorld.ts. Not a test file.
 *
 * It mounts the production Rent-a-Buddy router and runs the production request
 * sweeper. Both reach the database through the real supabase-js client over
 * postgrestSqlBridge, as paidChangeWorker.ts does. Nothing else can be reached:
 * every other fetch is refused and counted, so a notice that tried to leave the
 * machine would show up in `report`.
 */
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { _setTestFetch } from "../../lib/push.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

const databaseUrl = process.env.BOOKING_OWNER_DB!;
// Loopback by any of its names: CI reaches its service container as localhost. A query string
// is refused because pg would take another host from it.
const target = new URL(databaseUrl);
if (!process.send || !/^postgres(ql)?:$/.test(target.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
  || !/^\/booking_owner_[a-z0-9_]+$/.test(target.pathname) || target.search || target.hash)
  throw new Error("bookingOwnerBuddyApiProcess runs only against a booking-owner throwaway database on loopback");

const outside: string[] = [];
const loopback = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = String(input instanceof Request ? input.url : input);
  if (/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return loopback(input, init);
  outside.push(url.replace(/\?.*$/, ""));
  throw new Error("this process may not reach outside the machine");
}) as typeof fetch;

// Supply the same refusing stand-in explicitly. The push guard rejects an
// implicit fetch in tests before it can exercise the transient retry path.
_setTestFetch(globalThis.fetch);

const pool = new pg.Pool({ connectionString: databaseUrl, max: 6 });
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  },
};
// A person's bearer token is their own id.
const signedIn: Record<string, string> = {};
const bridge = makeBridge(engine, { url: "https://booking-owner.invalid", tokens: () => signedIn });
_setTestServiceClient(bridge.client);

let served: Promise<string> | undefined;
const commands: Record<string, (...args: any[]) => Promise<unknown>> = {
  signIn: async (id: string) => { signedIn[id] = id; },
  /** The production router on a loopback port. */
  serve: () => served ??= (async () => {
    const app = express();
    app.use(express.json());
    app.use((await import("../../routes/rentABuddy.ts")).default);
    return new Promise<string>((open) => { const s = app.listen(0, "127.0.0.1", () => open(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)); });
  })(),
  /** One pass of the production sweeper, started and stopped the way src/index.ts does. */
  async tick() {
    const sweeper = await import("../../lib/rentBuddyRequestSweeper.ts");
    const before = sweeper.getSweepStatus();
    sweeper.startBuddyRequestSweeper();
    try {
      for (let n = 0; n < 1200; n++) {
        const now = sweeper.getSweepStatus();
        if (now.lastRunAt !== before.lastRunAt) return { ran: true, status: now };
        if (now.consecutiveFailures !== before.consecutiveFailures) return { ran: false, status: now };
        await new Promise((r) => setTimeout(r, 25));
      }
      return { ran: false, status: sweeper.getSweepStatus(), timedOut: true };
    } finally { sweeper.stopBuddyRequestSweeper(); }
  },
  /** What the process tried to reach outside, and what the bridge could not model or the database refused. */
  report: async () => ({ outside: [...outside], unmodelled: [...bridge.unmodelled], failed: [...bridge.failed] }),
};

process.on("message", (m: { ask: number; command: string; args: unknown[] }) => {
  void (async () => {
    try { process.send!({ answer: m.ask, value: await commands[m.command]!(...m.args) }); }
    catch (err) { process.send!({ answer: m.ask, error: (err as Error).stack ?? String(err) }); }
  })();
});
// The listener and the pool would outlive a suite that died without stopping this process.
process.once("disconnect", () => process.exit(1));
process.send({ ready: true });

/**
 * The real routes in front of the made-up database of ownedFilesWorld.ts, for tests that ask one question of many
 * places at once: does a list, a card or a notice tell somebody more than the page itself does?
 */
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../../lib/http.js";
import { _markPostgrestBackedForTest } from "../../lib/supabase.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { globalErrorHandler } from "../../lib/errorEnvelope.js";
import { clearL1Cache } from "../../compass/CompassCacheEngine.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./ownedFilesWorld.js";

export type Row = Record<string, any>;
export interface Answer { status: number; body: any; text: string }

export const idOf = (kind: "a" | "b" | "c" | "d" | "e" | "f", n: number) => `ae000000-0000-4000-${kind === "f" ? "9" : kind === "a" || kind === "b" ? kind : "8"}00${kind}-${String(n).padStart(12, "0")}`;
export const person = (n: number) => idOf("a", n);
export const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

export interface ReadersWorld extends OwnedFilesWorld {
  /** Stand-ins for database functions, by name. */
  functions: Record<string, (args: any) => { data: any; error: any }>;
  profile(id: string): Row;
  add(table: string, ...rows: Row[]): void;
  block(from: string, to: string): void;
  follow(from: string, to: string): void;
  friends(a: string, b: string): void;
}

/** A fresh database with these people in it, already behind the routes. The names are also their bearer tokens and handles. */
export function readersWorld(people: Record<string, string>, flags: string[] = []): ReadersWorld {
  _resetRateLimit();
  invalidateFlagsCache();
  clearL1Cache(); // else a list Compass kept for the world before is served in this one
  const w = ownedFilesWorld() as ReadersWorld;
  w.functions = {};
  _markPostgrestBackedForTest(w.client);
  w.add = (table, ...rows) => { (w.tables[table] ??= []).push(...rows); };
  w.profile = (id) => w.tables.profiles!.find((p) => p.id === id)!;
  w.block = (from, to) => w.add("blocks", { id: `${from}-${to}`, blocker_id: from, blocked_id: to, created_at: at(-1) });
  w.follow = (from, to) => w.add("user_follows", { follower_id: from, following_id: to, created_at: at(-100) });
  w.friends = (a, b) => { const [user_a, user_b] = [a, b].sort(); w.add("user_friendships", { user_a, user_b, created_at: at(-100) }); };
  for (const [name, id] of Object.entries(people)) {
    w.tokens[name] = id;
    const shown = name[0]!.toUpperCase() + name.slice(1);
    w.add("profiles", {
      id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: name, username: name,
      name: `${shown} Realname`, display_name: `${shown} Realname`, full_name: `${shown} Realname`, avatar_url: null, home_city: null, home_country: null,
      current_city: null, interests: [], verified: false, open_to_meet: false, date_of_birth: "1990-01-01", created_at: "2025-01-01T00:00:00Z", user_account_states: [],
    });
  }
  w.add("feature_flags", ...flags.map((flag) => ({ flag, enabled: true })));
  const rpc = w.client.rpc.bind(w.client);
  (w.client as any).rpc = (name: string, args: any, ...rest: any[]) => {
    if (w.functions[name]) return Promise.resolve(w.functions[name]!(args));
    if (name !== "notification_insert_unless_duplicate") return (rpc as any)(name, args, ...rest);
    // The writer of a notice is a database function; this stand-in stores the row and answers as it does.
    const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), read_at: null, dismissed_at: null, ...args.p_row };
    w.add("notifications", row);
    return Promise.resolve({ data: { outcome: "created", row, queued: true }, error: null });
  };
  _setTestClient(w.client as any, true);
  return w;
}

export interface Routes {
  call(who: string | null, path: string, method?: string, body?: unknown): Promise<Answer>;
  close(): Promise<void>;
}

/** The named files of src/routes behind /api, and those of `root` at the address itself (web pages). */
export async function serveRoutes(names: string[], root: string[] = []): Promise<Routes> {
  const app = express();
  app.use(express.json());
  const log: any = { info() {}, debug() {}, warn() {}, error() {}, child: () => log };
  app.use((req: any, _res, next) => { req.log = log; next(); });
  for (const name of root) app.use((await import(`../../routes/${name}.js`)).default);
  for (const name of names) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use(globalErrorHandler as any);
  const server: http.Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  return {
    async call(who, path, method = "GET", body) {
      const r = await fetch(base + path, {
        method, headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      let parsed: any = null;
      try { parsed = JSON.parse(text); } catch { /* a web page */ }
      return { status: r.status, body: parsed, text };
    },
    async close() { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); _clearTestClient(); },
  };
}

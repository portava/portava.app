/**
 * An administrator whose account is deactivated, waits for its deletion or is
 * deleted is no administrator.
 *
 * `profiles.role` stays 'admin' in all three states, and requireUser serves such
 * an account to its owner (to come back, or to stop the deletion). Until
 * 2026-12-18 the shared guard read the role alone, so all three read and wrote in
 * every administrators' route. Every route of the API whose path has /admin/ in
 * it is called here, so a new one with a check of its own is found the day it is
 * added. All data is synthetic and nothing leaves this process.
 *
 * Run: node --import tsx/esm --test src/test/adminAccountState.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { RoleUnreadableError, isAdmin, requireAdmin } from "../lib/requireAdmin.js";
import { _markPostgrestBackedForTest, _setTestServiceClient } from "../lib/supabase.js";

const ADMIN = "44444444-4444-4444-8444-444444444444";
const CLOSED = ["deactivated", "pending_deletion", "deleted"] as const;
type Row = Record<string, any>;

/** The administrator's own profile row, and the states an administrator set on the account. */
let profile: Row | null, states: Row[], profileDown: boolean;
/** Every table that was read or written, except by the check of who is asking. */
let touched: string[];

/** A client that answers as the database does: the columns a read names, an empty list for every table but the profile. */
function from(table: string): any {
  let columns = "", op = "GET", aboutMe = false, mine = false;
  const answer = (one: boolean) => {
    if (table === "profiles" && op === "GET" && aboutMe) {
      // The check of the account (requireUser) reads its own columns; only the read of the role can be down.
      if (profileDown && /\brole\b/.test(columns)) return { data: null, error: { code: "57014", message: "canceling statement" } };
      const row = profile && { ...profile, user_account_states: states };
      return { data: one ? row : row ? [row] : [], error: null };
    }
    // Whether the deletion of this very account has started is part of the check of who is asking (lib/accountErasureGate.ts). It has not.
    if (table === "user_deletion_requests" && op === "GET" && mine && columns === "status") return { data: one ? null : [], error: null };
    if (table !== "user_account_states" && table !== "feature_flags") touched.push(`${op} ${table}`);
    return { data: one ? null : [], error: null, count: 0 };
  };
  const b: any = new Proxy({}, { get: (_t, key) => {
    if (key === "then") return (ok: any, no: any) => Promise.resolve(answer(false)).then(ok, no);
    if (key === "maybeSingle" || key === "single") return async () => answer(true);
    return (...args: any[]) => {
      if (key === "select") columns = String(args[0] ?? "*");
      if (["insert", "update", "upsert", "delete"].includes(String(key))) op = String(key);
      if (key === "eq" && args[0] === "id" && args[1] === ADMIN) aboutMe = true;
      if (key === "eq" && args[0] === "user_id" && args[1] === ADMIN) mine = true;
      return b;
    };
  } });
  return b;
}
const client: any = {
  from,
  rpc: async (name: string) => { touched.push(`rpc ${name}`); return { data: null, error: null }; },
  auth: { getUser: async () => ({ data: { user: { id: ADMIN, email: "admin@synthetic.test" } }, error: null }) },
};
_markPostgrestBackedForTest(client);

let server: Server, origin: string;
const routes: Array<[string, string]> = [];
const said: string[] = [];

before(async () => {
  const { default: api } = await import("../routes/index.js");
  const walk = (router: any) => {
    for (const layer of router.stack) {
      if (layer.handle?.stack && !layer.route) walk(layer.handle);
      for (const method of layer.route ? Object.keys(layer.route.methods) : []) {
        const path = String(layer.route.path);
        // Two clean-ups and one job are for a scheduler that sends a secret; no account opens them.
        if (/^\/admin\/(cleanup\/(weather-cache|expired-stories)|jobs\/story-retention)$/.test(path)) continue;
        if (method !== "_all" && /\/admin(\/|$)/.test(path)) routes.push([method.toUpperCase(), path]);
      }
    }
  };
  walk(api);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error: (_why: object, m: string) => said.push(m) }; next(); });
  app.get("/guarded", async (req, res) => { const admin = await requireAdmin(req, res); if (admin) res.json({ ok: true }); });
  app.get("/named", async (req, res) => { const admin = await requireAdmin(req, res, { withDisplayName: true, roles: ["admin", "owner"] }); if (admin) res.json({ ok: true, name: admin.displayName }); });
  app.use("/api", api);
  app.use(globalErrorHandler); // what the server answers when a handler throws
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); _setTestServiceClient(null as any); });
beforeEach(() => {
  profile = { id: ADMIN, role: "admin", account_status: "active", display_name: "Synthetic Admin" };
  states = []; profileDown = false; touched = []; said.length = 0;
  _setTestServiceClient(client);
  _setTestClient(client, true);
});

async function call(method: string, path: string, sent: Row = {}) {
  const aborter = new AbortController();
  const late = setTimeout(() => aborter.abort(), 20_000);
  const r = await fetch(origin + path, { method, signal: aborter.signal, headers: { authorization: "Bearer synthetic", "content-type": "application/json" }, ...(method === "GET" || method === "HEAD" ? {} : { body: JSON.stringify(sent) }) });
  const type = r.headers.get("content-type") ?? "";
  if (type.includes("event-stream")) { aborter.abort(); clearTimeout(late); return { status: r.status, body: {} as Row }; }
  const text = await r.text();
  clearTimeout(late);
  let body: Row = {};
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: r.status, body };
}

describe("the shared guard", () => {
  for (const path of ["/guarded", "/named"]) {
    it(`${path}: an active account passes; the three closed states, with or without an appeal open, do not`, async () => {
      assert.equal((await call("GET", path)).status, 200);
      for (const state of CLOSED) {
        profile!.account_status = state;
        const r = await call("GET", path);
        assert.deepEqual([r.status, r.body.error, r.body.ok], [403, "forbidden", undefined], state);
        assert.equal(await isAdmin(client, ADMIN), false, state);
      }
    });
  }
  it("a restricted account is served as before: whether it should be is the owner's decision", async () => {
    states = [{ state: "restricted", expires_at: null }];
    assert.equal((await call("GET", "/guarded")).status, 200);
    assert.equal(await isAdmin(client, ADMIN), true);
  });
  it("a state that cannot be read, is missing or is no state opens nothing, and is logged", async () => {
    for (const [what, change, status] of [
      ["the read fails", () => { profileDown = true; }, 503], ["the column is missing", () => { delete profile!.account_status; }, 503],
      ["null", () => { profile!.account_status = null; }, 503], ["an unknown word", () => { profile!.account_status = "ACTIVE"; }, 403], ["no row", () => { profile = null; }, 403],
    ] as const) {
      profile = { id: ADMIN, role: "admin", account_status: "active" }; profileDown = false; said.length = 0;
      change();
      const r = await call("GET", "/guarded");
      // requireUser may refuse it first, with an answer of its own; what matters is that nothing opens.
      assert.ok([status, 401, 503].includes(r.status), `${what}: ${r.status}`);
      assert.equal(r.body.ok, undefined, what);
      // The predicate answers nothing when nothing could be read; "no administrator" is an answer.
      if (status === 503) await assert.rejects(isAdmin(client, ADMIN), RoleUnreadableError, what);
      else assert.equal(await isAdmin(client, ADMIN), false, what);
    }
  });
  it("somebody without the role is refused in every state with the same words as before", async () => {
    profile!.role = "user";
    for (const state of ["active", ...CLOSED]) {
      profile!.account_status = state;
      const r = await call("GET", "/guarded");
      assert.deepEqual([r.status, r.body.message], [403, "Admin role required"], state);
      assert.equal(await isAdmin(client, ADMIN), false);
    }
  });
});

describe("every administrators' route of the API", () => {
  const fill = (path: string) => path.replace(/:[A-Za-z]+(\([^)]*\))?/g, () => randomUUID()).replace(/\{[^}]*\}|\*\w*/g, "x");
  for (const state of CLOSED) {
    it(`refuses an account that is ${state}, and reads and writes nothing for it`, async () => {
      assert.ok(routes.length > 200, `${routes.length} routes`);
      profile!.account_status = state;
      const open: string[] = [];
      const queue = [...routes];
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const r = await call(next[0], `/api${fill(next[1])}`);
          if (r.status !== 403) open.push(`${next.join(" ")} ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
        }
      }));
      assert.deepEqual(open.sort(), []);
      // featured/accept-permission and …/decline-permission are answered by the author of the post, so whose it is comes first.
      assert.deepEqual([...new Set(touched)], ["GET posts"]);
    });
  }
  it("says 503 and not 403 when the role cannot be read, and reads and writes nothing", async () => {
    profileDown = true;
    const wrong: string[] = [];
    const queue: Array<[string, string, Row?]> = [...routes, ["POST", "/stamps/recalculate/:userId"], ["GET", "/compass/debug/recommendations"], ["GET", "/compass/value-delivered"],
      ["POST", "/visuals/generate", { entityType: "place", entityId: randomUUID(), purpose: "place_header" }]];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const r = await call(next[0], `/api${fill(next[1])}`, next[2]);
        if (r.status !== 503) wrong.push(`${next[0]} ${next[1]} ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      }
    }));
    // Two routes are for the author of a post, and say so.
    assert.deepEqual(wrong.filter((w) => !/-permission\/:postId 403 .*Only the post author/.test(w)).sort(), []);
    assert.deepEqual([...new Set(touched)], ["GET posts"]);
  });
  it("serves the active one (control)", async () => {
    const refused: string[] = [];
    for (const [method, path] of routes.filter(([m]) => m === "GET")) {
      const r = await call(method, `/api${fill(path)}`);
      if ([401, 403].includes(r.status) && r.body.error !== "feature_disabled") refused.push(path);
    }
    assert.deepEqual(refused, []);
  });
});

it("no route or service reads the role by itself: it would not see the account's state", () => {
  const src = fileURLToPath(new URL("../", import.meta.url));
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "test" ? [] : files(p)) : p.endsWith(".ts") && !p.endsWith("database.types.ts") ? [p] : [];
  });
  const found: string[] = [];
  for (const file of files(src)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/from\(\s*["'`]profiles["'`](?: as any)?\s*\)\s*\.select\(\s*(["'`])(.*?)\1/gs)) if (/\brole\b/.test(m[2]!)) found.push(`${file.slice(src.length)}: ${m[2]!.split(",").map((c) => c.trim()).includes("account_status")}`);
  }
  // The guard, and lists of accounts that show the role next to the state.
  assert.deepEqual([...new Set(found)].sort(), ["lib/requireAdmin.ts: true", "routes/admin.ts: true"]);
});

/**
 * Removing somebody from a circle on the migrated schema: the old acceptance ends with the
 * membership, and a new invitation works. The routes run through the real supabase-js client.
 *
 * Run: LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/circleMemberRemoval.db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool } from "pg";
import { _setTestClient } from "../../lib/http.js";
import { confirmedCircleMembers } from "../../lib/circleConsent.js";
import { HAVE_DB, LOCAL_DB_URL } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

describe("circle member removal", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set" }, () => {
  let pool: Pool, bridge: Bridge, server: Server, base: string;
  const owner = randomUUID(), member = randomUUID();
  const sql = async (text: string) => (await pool.query(text)).rows;
  const engine = {
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const c = await pool.connect();
      try {
        await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const v = Object.values(last?.rows?.[0] ?? { v: null })[0];
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    query: sql,
  };
  const call = async (method: string, path: string, as: string, body?: unknown) => {
    const r = await fetch(`${base}/api${path}`, { method, headers: { authorization: `Bearer t-${as}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() as any };
  };
  const join = async () => {
    const asked = await call("POST", "/circle-invites", owner, { recipientId: member });
    assert.equal(asked.body.status, "pending", JSON.stringify(asked.body));
    const accepted = await call("POST", `/circle-invites/${asked.body.inviteId}/accept`, member);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  };
  const agreed = async () => {
    const read = await confirmedCircleMembers(bridge.client as any, owner, [member]);
    assert.ok(read.ok); return read.ids.has(member);
  };

  before(async () => {
    pool = new Pool({ connectionString: LOCAL_DB_URL, max: 6, options: "-c search_path=public,extensions" });
    bridge = makeBridge(engine as any, { url: "http://circle-removal.invalid", tokens: () => ({ [`t-${owner}`]: owner, [`t-${member}`]: member }) });
    _setTestClient(bridge.client, true);
    for (const id of [owner, member]) await sql(`INSERT INTO auth.users (id,email) VALUES ('${id}','${id}@local.test');
      INSERT INTO public.profiles (id,handle,name) VALUES ('${id}','c_${id.slice(0, 8)}','Fixture') ON CONFLICT (id) DO NOTHING;`);
    const app = express(); app.use(express.json());
    app.use((r: any, _s, next) => { r.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use("/api", (await import("../../routes/friends.js")).default);
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    _setTestClient(null as any, false);
    if (!pool) return;
    await sql(`DELETE FROM public.message_threads WHERE circle_owner_id = '${owner}'`);
    await sql(`DELETE FROM public.profiles WHERE id IN ('${owner}','${member}'); DELETE FROM auth.users WHERE id IN ('${owner}','${member}');`);
    await pool.end();
  });

  it("the old acceptance ends with the membership; only a new invitation, accepted again, counts", async () => {
    await join();
    assert.equal(await agreed(), true, "CONTROL: a member who accepted");
    assert.equal((await call("DELETE", `/circles/${owner}/members/${member}`, owner)).status, 200);
    await sql(`INSERT INTO public.circle_memberships (user_id, other_id) VALUES ('${owner}', '${member}')`);
    assert.equal(await agreed(), false, "a membership written back by hand");
    assert.equal((await call("DELETE", `/circles/${owner}/members/${member}`, owner)).status, 200, "and it can be removed again");
    await join();
    assert.equal(await agreed(), true, "a new invitation, accepted");
    assert.equal((await sql(`SELECT 1 FROM public.circle_memberships WHERE user_id='${owner}' AND other_id='${member}'`)).length, 1);
  });
});

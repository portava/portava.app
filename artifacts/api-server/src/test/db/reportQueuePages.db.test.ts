/**
 * The pages of a report list while its reports change, over HTTP against the real schema.
 *
 * The lists are paged by number: page two begins after the first N rows as they are when page two is asked for. A
 * report that a colleague closes in between moves the rest up by one, and one that arrives moves it down. So a list
 * is only whole if its order is complete (reports of the same moment included) and if the reader can see that it
 * moved. `readAll` below is the reader of the app: useReportQueue (src/screens/admin/reportQueue.tsx) with the page
 * check of src/services/reportsAdmin.ts. It keeps a list whose total stayed the same, whose pages have the length
 * that total promises and in which no report comes twice; otherwise it says that the queue changed and starts again.
 *
 * The routes, supabase-js and PostgreSQL are real; PostgREST is postgrestSqlBridge.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, removeAtEnd } from "./localDb.js";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool!.connect();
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
/** Synthetic rows without the triggers and foreign keys of the rest of the product. */
const bare = (sql: string) => pool!.query(`BEGIN; SET LOCAL session_replication_role = replica; ${sql}; COMMIT`);

/** `me` reads the lists, `colleague` works in them at the same time, `reporter` wrote the reports, `author` is reported. */
const me = randomUUID(), colleague = randomUUID(), reporter = randomUUID(), author = randomUUID();
const people = [me, colleague, reporter, author].map(lit).join(",");
let server: Server, origin: string;

const LIMIT = 3, COUNT = 7;
/** Later than what other suites leave on this database, so that these come first. */
const SAME_MOMENT = "2099-01-01T00:00:00Z", LATER = "2099-01-01T00:00:01Z";

type Queue = {
  name: string; table: "moderation_reports" | "reports"; who: string; path: (page: number) => string;
  add: (at: string) => Promise<string>;
  /** Only the lists that show open reports lose one that is closed. */
  onlyOpen: boolean;
  close: (id: string) => Promise<void>;
};
const post = async () => { const id = randomUUID(); await bare(`INSERT INTO public.posts(id,author_id,content) VALUES('${id}','${author}','synthetic')`); return id; };
async function addModern(at: string) {
  const id = randomUUID();
  await bare(`INSERT INTO public.moderation_reports(id,reporter_id,subject_type,subject_id,category,created_at) VALUES('${id}','${reporter}','post','${await post()}','underage','${at}')`);
  return id;
}
async function addLegacy(at: string) {
  const id = randomUUID();
  await bare(`INSERT INTO public.reports(id,reporter_id,target_type,target_id,reason_code,created_at) VALUES('${id}','${reporter}','post','${await post()}','spam','${at}')`);
  return id;
}
async function accepted(path: string, body: Row) { const r = await call(colleague, "POST", path, body); assert.equal(r.status, 200, r.text); }
const closeModern = (id: string) => accepted(`/admin/moderation/reports/${id}/review`, { decision: "dismissed" });
const closeLegacy = (id: string) => accepted(`/admin/reports/${id}/dismiss`, { notes: null });
const numbered = (path: string, query: string) => (page: number) => `${path}?page=${page}&limit=${LIMIT}&${query}`;
const QUEUES: Queue[] = [
  { name: "the queue of the app's Report button, open", table: "moderation_reports", who: me, path: numbered("/admin/moderation/reports", "status=open&category=underage"), add: addModern, onlyOpen: true, close: closeModern },
  { name: "the same queue, every status", table: "moderation_reports", who: me, path: numbered("/admin/moderation/reports", "status=all&category=underage"), add: addModern, onlyOpen: false, close: closeModern },
  { name: "the older queue, open", table: "reports", who: me, path: numbered("/admin/reports", "status=open&type=post"), add: addLegacy, onlyOpen: true, close: closeLegacy },
  { name: "the older queue, every status", table: "reports", who: me, path: numbered("/admin/reports", "view=all&type=post"), add: addLegacy, onlyOpen: false, close: closeLegacy },
  { name: "a person's own reports", table: "reports", who: reporter, path: (page) => `/me/reports?limit=${LIMIT}&offset=${(page - 1) * LIMIT}`, add: addLegacy, onlyOpen: false, close: closeLegacy },
];

before(async () => {
  if (!HAVE_DB) return;
  removeAtEnd(me, colleague, reporter, author);
  await bare(`INSERT INTO auth.users(id,email) VALUES ${[me, colleague, reporter, author].map((id) => `('${id}','${id}@local.test')`).join(",")};
    INSERT INTO public.profiles(id,handle,name,role) VALUES ${[[me, "admin"], [colleague, "admin"], [reporter, "user"], [author, "user"]].map(([id, role]) => `('${id}','rq_${id!.slice(0, 8)}','Synthetic','${role}')`).join(",")}`);
  const bridge = makeBridge(engine, { url: "https://report-pages.invalid", tokens: () => Object.fromEntries([me, colleague, reporter].map((id) => [id, id])) });
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", (await import("../../routes/index.js")).default);
  app.use((await import("../../lib/errorEnvelope.js")).globalErrorHandler);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { _resetRateLimit(); });
afterEach(async () => {
  if (!HAVE_DB) return;
  await bare(`DELETE FROM public.moderation_reports WHERE reporter_id='${reporter}'; DELETE FROM public.reports WHERE reporter_id='${reporter}';
    DELETE FROM public.posts WHERE author_id='${author}'; DELETE FROM public.moderation_actions WHERE performed_by IN ('${me}','${colleague}')`);
});
after(async () => {
  if (!HAVE_DB) return;
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  await pool!.query(`DELETE FROM public.notifications WHERE user_id IN (${people})`);
  await pool!.query(`DELETE FROM auth.users WHERE id IN (${people})`);
  await pool!.end();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${origin}/api${path}`, {
    method, signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Row };
}

/** The whole list as the app reads it, or "changed". `between` runs after page one. */
async function readAll(q: Queue, between: () => Promise<unknown> = async () => {}): Promise<string[] | "changed"> {
  const seen: string[] = [];
  let total: number | undefined;
  for (let page = 1; total === undefined || seen.length < total; page++) {
    _resetRateLimit();
    const r = await call(q.who, "GET", q.path(page));
    assert.equal(r.status, 200, r.text);
    const ids = r.body.reports.map((x: Row) => x.id) as string[];
    if (total !== undefined && r.body.total !== total) return "changed";
    total = r.body.total as number;
    if (ids.length !== Math.min(LIMIT, Math.max(0, total - seen.length))) return "changed";
    seen.push(...ids);
    if (new Set(seen).size !== seen.length) return "changed";
    if (page === 1) await between();
  }
  return seen;
}
/** Seven reports of one moment, in the order of the list: the ids decide. */
async function seven(q: Queue): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < COUNT; i++) ids.push(await q.add(SAME_MOMENT));
  return ids.sort().reverse();
}
async function whole(q: Queue, between?: () => Promise<unknown>): Promise<string[]> {
  const list = await readAll(q, between);
  assert.notEqual(list, "changed");
  return list as string[];
}

for (const q of QUEUES) {
  describe(q.name, { skip }, () => {
    it("reports of one moment stand once each, in the same order on every page", async () => {
      const ids = await seven(q);
      assert.deepEqual((await whole(q)).slice(0, COUNT), ids);
      assert.deepEqual((await whole(q)).slice(0, COUNT), ids);
    });

    it("a colleague closes a report of page one before page two is read", async () => {
      const ids = await seven(q);
      const list = await readAll(q, () => q.close(ids[1]!));
      if (!q.onlyOpen) { assert.deepEqual(list.slice(0, COUNT), ids, "it stays where it was"); return; }
      // Page two begins one report too late: the fourth would never be shown. The total says so.
      assert.equal(list, "changed");
      assert.deepEqual((await whole(q)).slice(0, COUNT - 1), ids.filter((id) => id !== ids[1]));
    });

    it("a report arrives before page two is read", async () => {
      const ids = await seven(q);
      let arrived = "";
      assert.equal(await readAll(q, async () => { arrived = await q.add(LATER); }), "changed");
      assert.deepEqual((await whole(q)).slice(0, COUNT + 1), [arrived, ...ids]);
    });

    if (!q.onlyOpen) return;

    // The total is the same as before in the next two: it alone would not tell.
    it("one of page one is closed and another arrives: nothing that is still open is passed over", async () => {
      const ids = await seven(q);
      const list = await whole(q, async () => { await q.close(ids[1]!); await q.add(LATER); });
      assert.deepEqual(list.slice(0, COUNT), ids);
    });

    it("one of a later page is closed and another arrives: the reader sees a report twice, and starts again", async () => {
      const ids = await seven(q);
      let arrived = "";
      assert.equal(await readAll(q, async () => { await q.close(ids[5]!); arrived = await q.add(LATER); }), "changed");
      assert.deepEqual((await whole(q)).slice(0, COUNT), [arrived, ...ids.filter((id) => id !== ids[5])]);
    });

    it("everything after page one is closed: the next page is not taken for the end of the same list", async () => {
      const ids = await seven(q);
      const list = await readAll(q, async () => { for (const id of ids.slice(LIMIT)) await q.close(id); });
      assert.equal(list, "changed");
      assert.deepEqual((await whole(q)).slice(0, LIMIT), ids.slice(0, LIMIT));
    });
  });
}

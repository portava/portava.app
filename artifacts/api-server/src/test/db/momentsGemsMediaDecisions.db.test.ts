/**
 * A second request does not undo or repeat the first: Shared Moments, hidden gems, Trails, fresh views, posts, comments
 * and photos. Over HTTP through the real routes and PostgreSQL, on two structures:
 *
 *   without 4481   a copy of the database this suite is given, with 4481 taken out where it is installed
 *   with 4481      every check, also those that only the database can hold
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after
 * everything it has read. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions. PostgREST is
 * postgrestSqlBridge, Storage a table of files in memory. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import sharp from "sharp";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { authorizeMediaAccess } from "../../lib/mediaAccess.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { _resetPendingUploadSweepPosition, sweepAbandonedPendingUploads } from "../../services/media/PendingUploadSweep.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = file("../../migrations/4481_moments_and_photo_sources.sql");
const ROLLBACK = file("../../../../../db/rollback/2026-12-28-4481-moments-and-photo-sources-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.shared_moment_still_open()') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };
const FLAGS = ["external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled", "hidden_gems_enabled",
  "hidden_gem_verification_enabled", "hidden_gems_pulse_enabled", "local_guides_enabled", "trail_creation_enabled", "discovery_trails_enabled",
  "media_request_a_view_enabled", "media_canonical_enabled"];

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, client: any, server: Server, origin = "", admin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0;
const signedIn: Record<string, string> = {}, asked: string[] = [];
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    asked.push(...statements);
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy -= 1; }
  },
};

/** Lets `second` happen when `first` is about to send the statement `at`. Returns what each of them got. */
async function during<T>(at: RegExp, first: () => Promise<Answer>, second: () => Promise<T>): Promise<[Answer, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** A connection of its own that has done `sql` and not committed it, while `request` is on its way. It commits when the request waits for it, or has not. */
async function whileOpen(sql: string, request: () => Promise<Answer>): Promise<{ waited: boolean; answer: Answer }> {
  const other = new pg.Client({ connectionString: pool.options.connectionString });
  await other.connect();
  try {
    await other.query("BEGIN");
    await other.query(sql);
    let over = false, waited = false;
    const mine = request().finally(() => { over = true; });
    while (!over && !waited) {
      await new Promise((ok) => setTimeout(ok, 2));
      waited = (await other.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS w")).rows[0].w;
    }
    await other.query("COMMIT");
    return { waited, answer: await mine };
  } finally { await other.end(); }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

// ── Storage: files in memory. `storageRefuses` is a Storage that takes nothing. ──
const files = new Map<string, Buffer>();
let storageRefuses = false, whileStoring: (() => Promise<unknown>) | null = null;
const missing = { data: null, error: { message: "Object not found", status: 404, statusCode: "404" } };
const bucket = () => ({
  async download(p: string) { const f = files.get(p); return f ? { data: new Blob([new Uint8Array(f)]), error: null } : missing; },
  async upload(p: string, bytes: Uint8Array) {
    if (storageRefuses) return { data: null, error: { message: "storage timeout" } };
    if (whileStoring) { const go = whileStoring; whileStoring = null; await go(); }
    files.set(p, Buffer.from(bytes)); return { data: { path: p }, error: null };
  },
  async remove(paths: string[]) { return { data: paths.filter((p) => files.delete(p)).map((name) => ({ name })), error: null }; },
  async list(folder: string, o?: { search?: string }) {
    return { data: [...files.keys()].filter((k) => k.startsWith(`${folder}/`)).map((k) => ({ name: k.slice(folder.length + 1) })).filter((f) => !o?.search || f.name.includes(o.search)), error: null };
  },
  async info(p: string) { return files.has(p) ? { data: { size: files.get(p)!.length }, error: null } : missing; },
  async exists(p: string) { return { data: files.has(p), error: null }; },
  async createSignedUrl(p: string) { return { data: { signedUrl: `https://files.invalid/${p}` }, error: null }; },
});

const flag = (name: string, on: boolean) => {
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${name}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`);
  invalidateFlagsCache();
};

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION : ROLLBACK);
  for (const name of FLAGS) flag(name, true);
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://late-moments.invalid", tokens: () => signedIn });
  client = new Proxy(bridge.client as any, { get: (t, k) => (k === "storage" ? { from: bucket } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["sharedMoments", "hiddenGems", "trails", "mediaViewRequest", "posts", "postcards", "reportedContentRemoval", "adminMedia"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  admin = person("lateadmin");
  exec(`UPDATE profiles SET role='admin' WHERE id='${admin}'`);
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  _setTestFetch(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); invalidateFlagsCache(); }
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => JSON.stringify(a);
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));
const place = () => { const id = randomUUID(); exec(`INSERT INTO places(id,name,normalized_name,city) VALUES('${id}','Pier','pier','Goa')`); return id; };

// ── Shared Moments ───────────────────────────────────────────────────────────

const JOINS = /(INSERT INTO|UPDATE) public\."shared_moment_memberships"/, ADDS = /(INSERT INTO|UPDATE) public\."shared_moment_contributions"/;
async function moment() {
  const owner = person("momentowner"), guest = person("momentguest");
  const made = await call(owner, "POST", "/shared-moments", { title: "Beach day", joinPolicy: "approval_required", placeId: place() });
  assert.equal(made.status, 201, got(made));
  const m = made.body.moment.id as string, at = `/shared-moments/${m}`;
  return { m, owner, guest,
    invite: (who = guest) => call(owner, "POST", `${at}/invites`, { userId: who }),
    answer: (response: string, who = guest) => call(who, "POST", `${at}/respond`, { response }),
    ask: (who = guest) => call(who, "POST", `${at}/request`),
    decide: (response: string, who = guest) => call(owner, "POST", `${at}/requests/${who}/respond`, { response }),
    leave: (body: Row = {}, who = guest) => call(who, "POST", `${at}/leave`, body),
    archive: () => call(owner, "PATCH", at, { status: "archived" }),
    reopen: () => call(owner, "PATCH", at, { status: "active" }),
    add: (body: Row, who = guest) => call(who, "POST", `${at}/contributions`, body),
    approve: (id: string) => call(owner, "POST", `${at}/contributions/${id}/approve`),
    remove: (id: string, who = owner) => call(who, "DELETE", `${at}/contributions/${id}`),
    feed: async () => (await call(guest, "GET", `${at}/feed`)).body.items?.length as number,
    stored: (who = guest) => scalar(`SELECT status FROM shared_moment_memberships WHERE moment_id='${m}' AND user_id='${who}'`),
    noted: (event: string) => count(`shared_moment_audit_events WHERE moment_id='${m}' AND event_type='${event}'`),
    parts: () => rows<Row>(`SELECT caption,status,approved_by IS NOT NULL AS approved FROM shared_moment_contributions WHERE moment_id='${m}' ORDER BY created_at`) };
}
const accepted = async () => { const t = await moment(); await t.invite(); assert.equal((await t.answer("accept")).status, 200); return t; };

function moments(withMigration: boolean) {
  it("a second invitation on its way does not put somebody back who has just said yes", async () => {
    const t = await moment();
    assert.equal((await t.invite()).status, 201);
    const again = await t.invite();
    assert.deepEqual([again.status, again.body.ok, t.noted("invited")], [201, true, 1], got(again));
    const t2 = await moment();
    exec(`INSERT INTO shared_moment_memberships(moment_id,user_id,role,status) VALUES('${t2.m}','${t2.guest}','member','declined')`);
    const [late, first] = await during(JOINS, () => t2.invite(), async () => { const r = await t2.invite(); await t2.answer("accept"); return r; });
    assert.equal(first.status, 201, got(first));
    assert.equal(t2.stored(), "accepted");
    assert.deepEqual([late.status, late.body.status, t2.noted("invited")], [200, "accepted", 1], got(late));
    const t3 = await moment();
    const [new1] = await during(JOINS, () => t3.invite(), async () => { await t3.invite(); await t3.answer("accept"); });
    assert.deepEqual([new1.status, new1.body.status, t3.stored()], [200, "accepted", "accepted"], got(new1));
  });
  it("asking to join again does not undo the approval, and says the same while it waits", async () => {
    const t = await moment();
    const [late] = await during(JOINS, () => t.ask(), async () => { await t.ask(); await t.decide("accept"); });
    assert.deepEqual([late.status, late.body.status, t.stored()], [200, "accepted", "accepted"], got(late));
    const t2 = await moment();
    for (let i = 0; i < 2; i += 1) { const r = await t2.ask(); assert.deepEqual([r.status, r.body.status], [201, "requested"], got(r)); }
    assert.equal(t2.noted("join_requested"), 1);
    await settled();
    assert.equal(count(`notifications WHERE user_id='${t2.owner}'`), 1);
    const t3 = await moment();
    await t3.invite();
    const invited = await t3.ask();
    assert.deepEqual([invited.status, invited.body.ok, t3.stored()], [200, true, "invited"], got(invited));
  });
  it("the same answer again is answered as the first one", async () => {
    for (const answer of ["accept", "decline"] as const) {
      const status = `${answer.slice(0, answer === "accept" ? 6 : 7)}${answer === "accept" ? "ed" : "d"}`;
      const t = await moment();
      await t.invite();
      for (let i = 0; i < 2; i += 1) { const r = await t.answer(answer); assert.deepEqual([r.status, r.body.status], [200, status], got(r)); }
      assert.equal(t.noted(`invite_${status}`), 1);
      const t2 = await moment();
      await t2.ask();
      for (let i = 0; i < 2; i += 1) { const r = await t2.decide(answer); assert.deepEqual([r.status, r.body.status], [200, status], got(r)); }
      assert.equal(t2.noted(`join_request_${status}`), 1);
      const other = await t2.decide(answer === "accept" ? "decline" : "accept");
      assert.deepEqual([other.status, t2.stored()], [404, status], got(other));
    }
    const t = await accepted();
    await t.add({ caption: "Low tide" });
    for (let i = 0; i < 2; i += 1) { const r = await t.leave({ takeBack: true }); assert.deepEqual([r.status, r.body.takenBack], [200, true], got(r)); }
    assert.deepEqual([t.stored(), t.noted("left"), t.parts()[0]!.status], ["left", 1, "removed"]);
    assert.equal((await t.leave({}, person("momentstranger"))).body.error, "not_member");
  });
  it("two answers at once leave the one that was first", async () => {
    const t = await moment();
    await t.invite();
    const [late] = await during(JOINS, () => t.answer("accept"), () => t.answer("accept"));
    assert.deepEqual([late.status, t.stored(), t.noted("invite_accepted")], [200, "accepted", 1], got(late));
    const t2 = await accepted();
    const [left] = await during(JOINS, () => t2.leave(), () => t2.leave());
    assert.deepEqual([left.status, t2.noted("left")], [200, 1], got(left));
  });
  it("the same contribution again keeps its approval, and other words wait for a new one", async () => {
    const t = await accepted(), post = randomUUID();
    exec(`INSERT INTO posts(id,author_id,content,visibility,status) VALUES('${post}','${t.guest}','sunset','public','active')`);
    const first = await t.add({ postId: post }), id = first.body.contribution.id;
    assert.equal((await t.approve(id)).status, 200);
    assert.equal((await t.approve(id)).status, 200);
    const again = await t.add({ postId: post });
    assert.deepEqual([again.status, again.body.contribution.id, again.body.contribution.status, await t.feed()], [201, id, "approved", 1], got(again));
    assert.deepEqual([t.noted("contribution_submitted"), t.noted("contribution_approved")], [1, 1]);
    const words = await t.add({ postId: post, caption: "Look" });
    assert.deepEqual([words.status, t.parts()], [201, [{ caption: "Look", status: "pending", approved: false }]], got(words));
    for (let i = 0; i < 2; i += 1) assert.equal((await t.remove(id, t.guest)).status, 200);
    assert.equal(t.noted("contribution_removed"), 1);
    const back = await t.add({ postId: post, caption: "Look" });
    assert.deepEqual([back.status, back.body.contribution.status, back.body.contribution.removed_at], [201, "pending", null], got(back));
    const t2 = await accepted();
    const [late] = await during(ADDS, () => t2.add({ caption: "Low tide" }), async () => { const r = await t2.add({ caption: "Low tide" }); await t2.approve(r.body.contribution.id); });
    assert.deepEqual([late.status, t2.parts()], [201, [{ caption: "Low tide", status: "approved", approved: true }]], got(late));
    const [other] = await during(ADDS, () => t.add({ postId: post, caption: "Other words" }), () => t.remove(id));
    assert.deepEqual([other.status, other.body.error, t.parts()[0]!.status], [409, "conflict", "removed"], "what the owner removes meanwhile stays removed");
  });
  it("the owner's invitation reaches somebody whose open one came from a person they block", async () => {
    const t = await moment(), manager = person("momentmanager");
    await t.invite(manager);
    await t.answer("accept", manager);
    exec(`UPDATE shared_moment_memberships SET role='manager' WHERE moment_id='${t.m}' AND user_id='${manager}'`);
    const byManager = () => call(manager, "POST", `/shared-moments/${t.m}/invites`, { userId: t.guest });
    assert.equal((await byManager()).status, 201);
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${t.guest}','${manager}')`);
    const seen = async () => (await call(t.guest, "GET", "/me/shared-moment-invites")).body.invites?.length;
    assert.equal(await seen(), 0);
    for (let i = 0; i < 2; i += 1) assert.equal((await t.invite()).status, 201);
    assert.deepEqual([await seen(), t.noted("invited")], [1, 3], "one record for each person who invited them, and one for the manager");
    exec(`DELETE FROM blocks WHERE blocked_id='${manager}'`);
    assert.equal((await byManager()).status, 201);
    assert.equal(scalar(`SELECT invited_by FROM shared_moment_memberships WHERE moment_id='${t.m}' AND user_id='${t.guest}'`), t.owner, "the owner's own stays");
    const [late] = await during(JOINS, () => t.invite(), async () => t.answer("accept")).catch(() => [null]);
    assert.equal(late, null, "the owner's second one writes nothing");
  });
  it("an archived Moment takes nobody and nothing new, and still lets people go", async () => {
    const t = await accepted(), waiting = person("momentwaits"), invited = person("momentinvited");
    await t.ask(waiting);
    await t.invite(invited);
    const kept = (await t.add({ caption: "Low tide" })).body.contribution.id;
    assert.equal((await t.archive()).status, 200);
    for (const refused of [await t.answer("accept", invited), await t.decide("accept", waiting), await t.invite(person("momentnew")), await t.add({ caption: "Too late" })]) {
      assert.deepEqual([refused.status, refused.body.error], [409, "conflict"], got(refused));
      assert.match(refused.body.message, /archived/);
    }
    assert.deepEqual([t.stored(invited), t.stored(waiting), t.parts().map((p) => p.caption)], ["invited", "requested", ["Low tide"]]);
    assert.equal((await t.answer("accept", t.guest)).status, 200, "an earlier yes stays a yes");
    assert.equal((await t.add({ caption: "Low tide" })).status, 201, "and what was added before is still there");
    assert.equal((await t.approve(kept)).status, 200);
    assert.equal((await t.answer("decline", invited)).status, 200);
    assert.equal((await t.decide("decline", waiting)).status, 200);
    assert.equal((await t.remove(kept, t.guest)).status, 200);
    assert.equal((await t.leave()).status, 200);
    await t.reopen();
    assert.equal((await t.invite()).status, 201);
  });
  it("a block with the owner is not told apart by the archiving", async () => {
    const t = await moment();
    await t.invite();
    await t.archive();
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${t.owner}','${t.guest}')`);
    const refused = await t.answer("accept");
    assert.deepEqual([refused.status, refused.body.message], [404, "No pending invitation"], got(refused));
    const t2 = await moment();
    await t2.ask();
    assert.equal((await t2.decide("accept")).status, 200);
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${t2.guest}','${t2.owner}')`);
    const again = await t2.decide("accept"), never = await t2.decide("accept", person("momentstranger"));
    assert.deepEqual([again.status, again.body.message], [404, "No pending join request"], got(again));
    assert.deepEqual(again, never, "a repeated yes says nothing about the block");
  });
  if (withMigration) it("a Moment that is archived at the same moment takes nobody and nothing new either", async () => {
    const t = await moment();
    await t.invite();
    const t2 = await moment();
    await t2.ask();
    const t3 = await accepted(), t4 = await moment();
    for (const [at, who, first] of [[JOINS, t, () => t.answer("accept")], [JOINS, t2, () => t2.decide("accept")], [ADDS, t3, () => t3.add({ caption: "Low tide" })], [JOINS, t4, () => t4.invite()]] as const) {
      const [late, archived] = await during(at, first, who.archive);
      assert.equal(archived.status, 200, got(archived));
      assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    }
    assert.deepEqual([t.stored(), t2.stored(), t3.parts(), t4.stored() ?? null], ["invited", "requested", [], null]);
    exec(`UPDATE shared_moment_contributions SET caption=NULL WHERE moment_id='${t3.m}'; DELETE FROM shared_moments WHERE id='${t.m}'`);
  });
  if (withMigration) it("joining, adding and archiving wait for each other", async () => {
    const t = await moment(), t2 = await accepted(), t3 = await moment();
    await t.invite();
    await t3.invite();
    const archive = (m: string) => `UPDATE shared_moments SET status='archived',archived_at=now() WHERE id='${m}'`;
    for (const [m, late] of [[t.m, () => t.answer("accept")], [t2.m, () => t2.add({ caption: "Low tide" })]] as const) {
      const { waited, answer } = await whileOpen(archive(m), late);
      assert.deepEqual([waited, answer.status, answer.body.error], [true, 409, "conflict"], got(answer));
    }
    assert.deepEqual([t.stored(), t2.parts()], ["invited", []]);
    const joined = await whileOpen(`UPDATE shared_moment_memberships SET status='accepted' WHERE moment_id='${t3.m}' AND user_id='${t3.guest}'`, t3.archive);
    assert.deepEqual([joined.waited, joined.answer.status, t3.stored()], [true, 200, "accepted"], got(joined.answer));
  });
}

// ── Hidden gems ──────────────────────────────────────────────────────────────

function gem() {
  const g = randomUUID(), owner = person("gemowner");
  exec(`INSERT INTO hidden_gems(id,name,category,city,country,latitude,longitude,status,submitted_by) VALUES('${g}','Quiet cove','beach','Goa','India',15.5,73.75,'active','${owner}')`);
  return { g, owner, checkIn: (who: string, latitude = 15.5) => call(who, "POST", `/hidden-gems/${g}/verify-visit`, { latitude, longitude: 73.75 }),
    stored: (who: string) => one<Row>(`SELECT visit_count::int AS counted,(SELECT count(*)::int FROM hidden_gem_visits WHERE gem_id='${g}') AS visits,
      (SELECT count(*)::int FROM posts WHERE author_id='${who}' AND category='hidden_gem_checkin') AS posts FROM hidden_gems WHERE id='${g}'`),
    level: () => scalar(`SELECT verification_level FROM hidden_gems WHERE id='${g}'`), state: () => scalar(`SELECT status FROM hidden_gems WHERE id='${g}'`),
    report: (who: string, reason = "inaccurate") => call(who, "POST", `/hidden-gems/${g}/report`, { reason }),
    resolve: (outcome: string) => call(admin, "POST", `/admin/hidden-gems/${g}/resolve-report`, { outcome }),
    reports: () => one<Row>(`SELECT report_count::int AS counted,(SELECT count(*)::int FROM hidden_gem_reports WHERE gem_id='${g}') AS reports FROM hidden_gems WHERE id='${g}'`) };
}
function gems() {
  it("the same check-in again is one visit, one count and one post", async () => {
    const t = gem(), visitor = person("gemvisitor");
    const first = await t.checkIn(visitor);
    await settled();
    const again = await t.checkIn(visitor);
    await settled();
    assert.deepEqual([first.status, first.body.ok, again.status, again.body.ok, again.body.visitId], [200, true, 200, true, first.body.visitId], got(again));
    assert.deepEqual(t.stored(visitor), { counted: 1, visits: 1, posts: 1 });
    const t2 = gem(), other = person("gemvisitor");
    const [late, meanwhile] = await during(/INSERT INTO public\."hidden_gem_visits"/, () => t2.checkIn(other), () => t2.checkIn(other));
    await settled();
    assert.deepEqual([late.status, late.body.visitId], [200, meanwhile.body.visitId], got(late));
    assert.deepEqual(t2.stored(other), { counted: 1, visits: 1, posts: 1 });
  });
  it("another day is another visit, and somebody else's visit counts too", async () => {
    const t = gem(), visitor = person("gemvisitor");
    await t.checkIn(visitor);
    await settled();
    exec(`UPDATE hidden_gem_visits SET visited_at=now()-interval '25 hours' WHERE gem_id='${t.g}'`);
    const next = await t.checkIn(visitor);
    await settled();
    assert.equal(next.status, 200, got(next));
    assert.deepEqual(t.stored(visitor), { counted: 2, visits: 2, posts: 2 });
    await t.checkIn(person("gemvisitor"));
    await settled();
    assert.equal(t.stored(visitor).counted, 3);
  });
  it("a check-in that did not count does not stand for one that does", async () => {
    const t = gem(), visitor = person("gemvisitor");
    const far = await t.checkIn(visitor, 16);
    assert.deepEqual([far.body.ok, far.body.error], [false, "too_far"], got(far));
    exec(`INSERT INTO hidden_gem_visits(gem_id,user_id,distance_m,trust_level,is_suspicious) VALUES('${t.g}','${visitor}',5,'pending_review',true)`);
    exec(`DELETE FROM location_snapshots WHERE user_id='${visitor}'`); // or the way from there to here would be too fast
    const near = await t.checkIn(visitor);
    await settled();
    assert.deepEqual([near.body.ok, near.body.isSuspicious, t.stored(visitor)], [true, false, { counted: 1, visits: 3, posts: 1 }], got(near));
  });
  it("nothing follows a second time from the same check-in", async () => {
    flag("hidden_gems_passport_enabled", true);
    const t = gem(), visitor = person("gemvisitor");
    const follows = { stamp: /hidden_gems_passport_enabled/, post: /hidden_gems_pulse_enabled/, arrival: /SELECT '\{\}'::jsonb \|\| jsonb_build_object\('id', _t0\."id"\) \|\| jsonb_build_object\('canonical_place_id'[^|]*FROM public\."hidden_gems"/ };
    const after = async () => { asked.length = 0; assert.equal((await t.checkIn(visitor)).body.ok, true); await settled(); return Object.entries(follows).filter(([, at]) => asked.some((q) => at.test(q))).map(([name]) => name); };
    assert.deepEqual([await after(), await after()], [["stamp", "post", "arrival"], []]);
  });
  it("a visitor's check-in does not lower a level that an administrator sets meanwhile", async () => {
    const t = gem();
    for (let i = 0; i < 5; i += 1) exec(`INSERT INTO hidden_gem_verifications(gem_id,user_id,method,result) VALUES('${t.g}','${person("gemother")}','gps_proximity','approved')`);
    const [late, decided] = await during(/UPDATE public\."hidden_gems"/, () => t.checkIn(person("gemvisitor")), () => call(admin, "POST", `/admin/hidden-gems/${t.g}/verify`, { result: "approved" }));
    assert.equal(decided.status, 200, got(decided));
    assert.deepEqual([t.level(), late.body.ok, late.body.verificationUpgraded], ["admin", true, false], got(late));
    const t2 = gem();
    for (let i = 0; i < 5; i += 1) exec(`INSERT INTO hidden_gem_verifications(gem_id,user_id,method,result) VALUES('${t2.g}','${person("gemother")}','gps_proximity','approved')`);
    assert.equal((await t2.checkIn(person("gemvisitor"))).body.verificationUpgraded, true);
    assert.equal(t2.level(), "community");
  });
  it("two taps at once on Report or on the guide application both get the answer of one", async () => {
    const t = gem(), who = person("gemreporter");
    const [late, first] = await during(/INSERT INTO public\."hidden_gem_reports"/, () => t.report(who), () => t.report(who));
    assert.deepEqual([first.status, late.status, late.body.ok, late.body.alreadyReported], [200, 200, true, true], got(late));
    assert.deepEqual(t.reports(), { counted: 1, reports: 1 });
    const guide = person("gemguide"), apply = () => call(guide, "POST", "/hidden-gems/guides/apply", { bio: "Born here", cityExpertise: ["Goa"] });
    const [second, one1] = await during(/INSERT INTO public\."local_guide_profiles"/, apply, apply);
    assert.deepEqual([one1.status, second.status, second.body.guide?.user_id, second.body.guide?.status], [201, 201, guide, "applicant"], got(second));
    const third = await apply();
    assert.deepEqual([third.status, third.body.guide], [201, one1.body.guide], got(third));
  });
  it("a gem that was merged stays merged when its old report is dismissed", async () => {
    const t = gem(), right = gem();
    await t.report(person("gemreporter"), "duplicate");
    assert.equal((await call(admin, "POST", `/admin/hidden-gems/${t.g}/merge`, { canonicalGemId: right.g })).status, 200);
    const dismissed = await t.resolve("dismissed");
    assert.deepEqual([dismissed.status, dismissed.body.ok, t.state(), t.reports().counted], [200, true, "merged", 0], got(dismissed));
    assert.equal(count(`hidden_gem_reports WHERE gem_id='${t.g}' AND status='pending'`), 0);
    const t2 = gem();
    await t2.report(person("gemreporter"));
    const [late] = await during(/UPDATE public\."hidden_gems"/, () => t2.resolve("dismissed"), () => call(admin, "POST", `/admin/hidden-gems/${t2.g}/merge`, { canonicalGemId: right.g }));
    assert.deepEqual([late.status, t2.state(), t2.reports().counted], [200, "merged", 0], got(late));
    const t3 = gem();
    await t3.report(person("gemreporter"));
    exec(`UPDATE hidden_gems SET status='hidden' WHERE id='${t3.g}'`);
    await t3.resolve("dismissed");
    assert.equal(t3.state(), "active", "any other gem comes back, as before");
  });
}

// ── Trails ───────────────────────────────────────────────────────────────────

function trails() {
  it("the same proposal again is answered with the Trail it made, also as the last one of the day", async () => {
    const who = person("trailmaker"), propose = (title: string, description?: string) => call(who, "POST", "/v1/discovery/trails", { title, destination: "goa", description });
    const names = ["Monsoon fort walks", "Sleepy library corners", "Riverside breakfast stalls"].map((n) => `${n} ${randomUUID().slice(0, 8)}`);
    const first = await propose(names[0]!);
    assert.equal(first.status, 201, got(first));
    const again = await propose(`  ${names[0]!.toUpperCase()} `);
    assert.deepEqual([again.status, again.body.trail?.id], [201, first.body.trail.id], got(again));
    const other = await propose(names[0]!, "With other words");
    assert.deepEqual([other.status, other.body.error], [409, "canonicalization_refused"], "a different proposal is not answered as saved");
    const parent = randomUUID();
    exec(`INSERT INTO trails(id,slug,title,destination,lifecycle_status) VALUES('${parent}','p-${parent}','Forts ${parent.slice(0, 8)}','goa','active')`);
    const below = await call(who, "POST", "/v1/discovery/trails", { title: names[0]!, destination: "goa", parentTrailId: parent });
    assert.notEqual(below.body.trail?.id, first.body.trail.id, "nor is one that belongs under another Trail");
    const [late, meanwhile] = await during(/"trail_propose"/, () => propose(names[1]!), () => propose(names[1]!));
    assert.deepEqual([meanwhile.status, late.status, late.body.trail?.id], [201, 201, meanwhile.body.trail.id], got(late));
    const [third, meanwhile3] = await during(/"trail_propose"/, () => propose(names[2]!), () => propose(names[2]!));
    assert.deepEqual([third.status, third.body.trail?.id], [201, meanwhile3.body.trail.id], got(third));
    assert.equal((await propose(names[2]!)).body.trail?.id, meanwhile3.body.trail.id);
    assert.equal(count(`trails WHERE created_by='${who}'`), 3);
    assert.equal((await propose(`A fourth idea ${randomUUID().slice(0, 8)}`)).status, 429);
    const stranger = await call(person("trailmaker"), "POST", "/v1/discovery/trails", { title: names[0]!, destination: "goa" });
    assert.equal(stranger.status, 409, "somebody else's is refused as before");
  });
  it("adding one's own item to a Trail again says that it is in it", async () => {
    const host = person("trailhost"), trail = randomUUID(), other = randomUUID(), e = randomUUID(), name = randomUUID().slice(0, 8);
    exec(`INSERT INTO trails(id,slug,title,destination,lifecycle_status) VALUES('${trail}','walks-${name}','Walks ${name}','goa','active'),('${other}','stalls-${name}','Stalls ${name}','goa','active');
      INSERT INTO events(id,host_id,title,state,visibility,starts_at,ends_at) VALUES('${e}','${host}','Walk','open','public',now()+interval '3 days',now()+interval '3 days 2 hours')`);
    const add = (to = trail, relationship = "primary") => call(host, "POST", `/v1/discovery/trails/${to}/suggestions`, { labels: [{ sourceType: "event", sourceId: e, relationship }] });
    for (let i = 0; i < 2; i += 1) { const r = await add(); assert.deepEqual([r.status, r.body.attached], [201, 1], got(r)); }
    assert.equal(count(`content_trails WHERE source_id='${e}'`), 1);
    const full = await add(other);
    assert.deepEqual([full.status, full.body.error], [409, "label_cap_refused"], "one main Trail, as before");
    const [late, meanwhile] = await during(/INSERT INTO public\."content_trails"/, () => add(other, "supporting"), () => add(other, "supporting"));
    assert.deepEqual([meanwhile.status, late.status, late.body.attached], [201, 201, 1], got(late));
    assert.equal(count(`content_trails WHERE source_id='${e}'`), 2);
  });
}

// ── Asking for a fresh view of a place ───────────────────────────────────────

function views() {
  const ask = (who: string, subjectId: string, question = "Busy?") => call(who, "POST", "/v1/media/view-requests", { subjectId, claimFamily: "crowd.level", question, city: "Goa" });
  const kept = (p: string) => rows<Row>(`SELECT r.status,m.status AS task FROM media_view_requests r LEFT JOIN intel_mission_candidates m ON m.id=r.mission_candidate_id WHERE r.subject_id='${p}' ORDER BY r.created_at`);
  it("one's own request again gets the same answer, and somebody else is told that one is open", async () => {
    const p = place(), a = person("viewer"), b = person("viewer");
    const first = await ask(a, p), again = await ask(a, p);
    assert.equal(first.status, 201, got(first));
    assert.deepEqual(again, first);
    for (const other of [await ask(b, p), await ask(a, p, "Is it raining?")]) assert.deepEqual([other.status, other.body.error], [409, "conflict"], got(other));
    assert.deepEqual(kept(p), [{ status: "open", task: "candidate" }]);
  });
  it("two at once leave one request and one task", async () => {
    const p = place(), a = person("viewer"), b = person("viewer");
    const [late, first] = await during(/INSERT INTO public\."media_view_requests"/, () => ask(a, p), () => ask(a, p));
    assert.deepEqual([late.status, late.body.requestId], [201, first.body.requestId], got(late));
    assert.equal(count(`intel_mission_candidates WHERE subject_id='${p}' AND status='candidate'`), 1);
    const p2 = place();
    const [second] = await during(/INSERT INTO public\."media_view_requests"/, () => ask(a, p2), () => ask(b, p2));
    assert.deepEqual([second.status, second.body.error], [409, "conflict"], got(second));
    assert.equal(count(`media_view_requests WHERE subject_id='${p2}'`), 1);
    assert.equal(count(`intel_mission_candidates WHERE subject_id='${p2}' AND status='candidate'`), 1);
  });
  it("a request ends with its time or its answer, and the place can be asked about again", async () => {
    const p = place(), a = person("viewer"), b = person("viewer");
    await ask(a, p);
    exec(`UPDATE media_view_requests SET created_at=now()-interval '90 days',expires_at=NULL WHERE subject_id='${p}'`); // as one was stored before
    const later = await ask(b, p);
    assert.equal(later.status, 201, got(later));
    assert.deepEqual(kept(p), [{ status: "expired", task: "expired" }, { status: "open", task: "candidate" }], "nobody is asked for the old one any more");
    exec(`UPDATE intel_mission_candidates SET status='completed',result='positive',evidence_contract='{"required_evidence":[]}' WHERE id='${later.body.missionCandidateId}'`);
    const answered = await ask(b, p);
    assert.deepEqual([answered.status, answered.body.requestId === later.body.requestId], [201, false], got(answered));
    assert.deepEqual(kept(p).map((r) => r.status), ["expired", "fulfilled", "open"]);
    assert.equal((await ask(a, p)).status, 409);
  });
  it("a request says how long it is open, and a task that was declined or ran out ends it", async () => {
    const p = place(), a = person("viewer"), b = person("viewer");
    await ask(a, p);
    assert.equal(scalar(`SELECT expires_at BETWEEN created_at+interval '23 hours 59 minutes' AND created_at+interval '24 hours 1 minute' FROM media_view_requests WHERE subject_id='${p}'`), "t");
    for (const [who, over] of [[b, "declined"], [a, "expired"]] as const) {
      exec(`UPDATE intel_mission_candidates SET status='${over}' WHERE subject_id='${p}' AND status='candidate'`);
      const next = await ask(who, p);
      assert.equal(next.status, 201, `${over}: ${got(next)}`);
    }
    assert.deepEqual(kept(p), [{ status: "expired", task: "declined" }, { status: "expired", task: "expired" }, { status: "open", task: "candidate" }]);
    exec(`UPDATE intel_mission_candidates SET status='dispatched' WHERE subject_id='${p}' AND status='candidate'; UPDATE media_view_requests SET expires_at=now()-interval '1 minute' WHERE subject_id='${p}' AND status='open'`);
    assert.equal((await ask(b, p)).status, 201);
    assert.deepEqual(kept(p).slice(2), [{ status: "expired", task: "dispatched" }, { status: "open", task: "candidate" }], "somebody who was asked already may still answer");
  });
  it("many requests of other kinds do not stand in the way", async () => {
    const p = place(), a = person("viewer");
    for (let i = 0; i < 21; i += 1) {
      _resetRateLimit();
      const r = await ask(a, p);
      assert.equal(r.status, 201, `${i}: ${got(r)}`);
      exec(`UPDATE media_view_requests SET expires_at=now()-interval '1 minute' WHERE subject_id='${p}'`);
    }
    exec(`INSERT INTO media_view_requests(requester_id,subject_id,claim_family,question,status,created_at) SELECT '${a}','${p}','kind.'||n,'?','expired',now()+interval '1 minute' FROM generate_series(1,200) n`);
    _resetRateLimit();
    const next = await ask(a, p);
    assert.equal(next.status, 201, got(next));
    asked.length = 0;
    assert.equal((await ask(a, p)).body.requestId, next.body.requestId);
    assert.equal(asked.some((q) => /UPDATE public\."(intel_mission_candidates|media_view_requests)"/.test(q)), false, "those that are over are not closed again");
  });
  it("near a protected gem every step is answered the same", async () => {
    const spots = [place(), place()], a = person("viewer"), b = person("viewer");
    exec(`INSERT INTO hidden_gems(id,name,category,city,country,latitude,longitude,status,submitted_by,sensitivity_level,canonical_place_id) VALUES('${randomUUID()}','Secret cove','beach','Goa','India',15.5,73.75,'active','${person("gemowner")}','protected','${spots[0]}')`);
    const helper = person("viewhelper");
    exec(`INSERT INTO media_view_request_optins(contributor_id,opted_in,eligible,city) VALUES('${helper}',true,true,'Goa')`);
    const seen = [];
    for (const p of spots) seen.push([await ask(a, p), await ask(a, p), await ask(b, p)].map((r) => [r.status, r.body.error ?? null, r.body.recipientCount ?? null, r.body.recipientsDetermined ?? null]));
    assert.deepEqual(kept(spots[0]!), [{ status: "open", task: "aborted" }], "nobody is asked");
    assert.deepEqual(seen[0], seen[1]);
    assert.equal(seen[0]![1]![2], 1);
    exec(`UPDATE media_view_requests SET expires_at=now()-interval '1 minute' WHERE subject_id IN ('${spots[0]}','${spots[1]}')`);
    const later = [];
    for (const p of spots) { asked.length = 0; const r = await ask(b, p); later.push([r.status, r.body.recipientCount, asked.length]); }
    assert.deepEqual(later[0], later[1], "also when it has run out, with as many steps");
    assert.deepEqual(kept(spots[0]!), [{ status: "expired", task: "aborted" }, { status: "open", task: "aborted" }]);
  });
}

// ── Posts and comments ───────────────────────────────────────────────────────

const livePost = (author: string) => { const p = randomUUID(); exec(`INSERT INTO posts(id,author_id,content,visibility,status,post_status) VALUES('${p}','${author}','x','public','active','published')`); return p; };
function posts() {
  it("the same text post sent twice at the same moment is one post, and both hear so", async () => {
    const a = person("author"), key = randomUUID(), send = () => call(a, "POST", "/posts", { content: "hello", visibility: "public", composerPublicationOperationId: key });
    const [late, first] = await during(/INSERT INTO public\."posts"/, send, send);
    assert.deepEqual([first.status, late.status, late.body.id], [201, 201, first.body.id], got(late));
    assert.equal((await send()).body.id, first.body.id);
    assert.equal(count(`posts WHERE author_id='${a}'`), 1);
  });
  it("a comment or reply that is sent again is stored, counted and told once", async () => {
    const a = person("author"), b = person("reader"), p = livePost(a), key = randomUUID();
    const say = (body = "Nice", k?: string) => call(b, "POST", `/posts/${p}/comments`, { body }, k ? { "idempotency-key": k } : {});
    const first = await say("Nice", key), again = await say("Nice", key);
    assert.deepEqual([first.status, again.status, again.body], [201, 201, first.body], got(again));
    const [late, meanwhile] = await during(/INSERT INTO public\."posts_comments"/, () => say("Two", `${key}-2`), () => say("Two", `${key}-2`));
    assert.deepEqual([late.status, late.body.comment?.id, late.body.commentCount], [201, meanwhile.body.comment.id, 2], got(late));
    const id = first.body.comment.id, answer = () => call(a, "POST", `/posts/${p}/comments/${id}/replies`, { body: "Thanks" }, { "idempotency-key": key });
    const reply = await answer(), reply2 = await answer();
    assert.deepEqual([reply.status, reply2.status, reply2.body.reply?.id], [201, 201, reply.body.reply.id], got(reply2));
    await settled();
    assert.equal(count(`posts_comments WHERE post_id='${p}'`), 3);
    assert.equal(count(`notifications WHERE user_id='${a}'`), 2);
    assert.equal(count(`notifications WHERE user_id='${b}'`), 1);
    await call(b, "PATCH", `/posts/${p}/comments/${id}`, { body: "Nicer" });
    const late2 = await say("Nice", key);
    assert.deepEqual([late2.status, late2.body.comment?.id, late2.body.comment?.body], [201, id, "Nicer"], "what it says by now");
    const twice = [await say("Same words"), await say("Same words")];
    assert.notEqual(twice[0]!.body.comment.id, twice[1]!.body.comment.id, "an app that sends no key keeps what it had");
    const other = await call(a, "POST", `/posts/${p}/comments`, { body: "Mine" }, { "idempotency-key": key });
    assert.equal(other.status, 201, "a key is one person's own");
    const words = await say("Other words", key);
    assert.deepEqual([words.status, words.body.comment?.body, words.body.comment?.id === id], [201, "Other words", false], "and stands for the same words only");
  });
  it("nobody is told or tagged again by a repeat, also when the first notice or tag is gone", async () => {
    const a = person("author"), b = person("reader"), p = livePost(a), key = randomUUID(), told = () => count(`notifications WHERE user_id IN ('${a}','${b}')`);
    const tagged = () => count(`tags WHERE tagged_user_id IN ('${a}','${b}')`);
    const handle = scalar(`SELECT handle FROM profiles WHERE id='${a}'`);
    const say = () => call(b, "POST", `/posts/${p}/comments`, { body: `Nice @${handle}` }, { "idempotency-key": key });
    const id = (await say()).body.comment.id, answer = () => call(a, "POST", `/posts/${p}/comments/${id}/replies`, { body: `Thanks @${scalar(`SELECT handle FROM profiles WHERE id='${b}'`)}` }, { "idempotency-key": key });
    assert.equal((await answer()).status, 201);
    await settled();
    assert.ok(told() >= 2 && tagged() === 2, `${told()} notices, ${tagged()} tags`);
    exec(`DELETE FROM notifications WHERE user_id IN ('${a}','${b}'); DELETE FROM tags WHERE tagged_user_id IN ('${a}','${b}')`);
    assert.deepEqual([(await say()).status, (await answer()).status], [201, 201]);
    await settled();
    assert.equal(told(), 0);
    assert.equal(tagged(), 0);
  });
  it("deleting one's comment again is done, and what was sent late does not bring it back", async () => {
    const a = person("author"), b = person("reader"), p = livePost(a), key = randomUUID();
    const say = () => call(b, "POST", `/posts/${p}/comments`, { body: "Nice" }, { "idempotency-key": key });
    const id = (await say()).body.comment.id, del = (who: string) => call(who, "DELETE", `/posts/${p}/comments/${id}`);
    const since = () => scalar(`SELECT deleted_at FROM posts_comments WHERE id='${id}'`), deleted: unknown[] = [];
    for (let i = 0; i < 2; i += 1) { const r = await del(b); assert.deepEqual([r.status, r.body.ok, r.body.commentCount], [200, true, 0], got(r)); deleted.push(since()); }
    assert.equal(deleted[0], deleted[1], "it was deleted the first time");
    assert.equal((await del(a)).status, 200, "the post's author may delete it too, and it is gone");
    assert.equal((await del(person("reader"))).status, 404);
    const late = await say();
    assert.deepEqual([late.status, late.body.error, count(`posts_comments WHERE post_id='${p}' AND deleted_at IS NULL`)], [404, "not_found", 0], got(late));
  });
  it("an edit of a comment that is deleted meanwhile is not reported as saved", async () => {
    const a = person("author"), b = person("reader"), p = livePost(a);
    const id = (await call(b, "POST", `/posts/${p}/comments`, { body: "Nice" })).body.comment.id;
    const edit = (body: string) => call(b, "PATCH", `/posts/${p}/comments/${id}`, { body });
    assert.equal((await edit("Nicer")).body.comment.body, "Nicer");
    const [late, gone] = await during(/UPDATE public\."posts_comments"/, () => edit("New"), () => call(a, "DELETE", `/posts/${p}/comments/${id}`));
    assert.deepEqual([gone.status, late.status, late.body.error], [200, 404, "not_found"], got(late));
    assert.equal(scalar(`SELECT body FROM posts_comments WHERE id='${id}'`), "Nicer");
  });
}

// ── Photos ───────────────────────────────────────────────────────────────────

const GPS = { IFD3: { GPSLatitudeRef: "N", GPSLatitude: "38/1 42/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "9/1 8/1 0/1" } };
async function photo(draft: boolean) {
  const u = person("photographer"), media = randomUUID();
  const post = draft ? (await call(u, "POST", "/postcards", { caption: "x", visibility: "public", operationId: randomUUID(), deferPublication: true })).body.id as string : livePost(u);
  const path = `${u}/${post}/${media}.jpg`, raw = await sharp({ create: { width: 300, height: 200, channels: 3, background: "red" } }).jpeg().withExif(GPS).toBuffer();
  files.set(path, raw);
  exec(`INSERT INTO post_media(id,post_id,user_id,storage_bucket,storage_path,media_type,mime_type,processing_status,moderation_status) VALUES('${media}','${post}','${u}','post-media','${path}','image','image/jpeg','pending','pending')`);
  return { u, post, media, path, complete: () => call(u, "POST", `/postcards/${post}/media/${media}/complete`, { mimeType: "image/jpeg", fileSizeBytes: raw.length, width: 300, height: 200 }),
    opens: (who: string) => authorizeMediaAccess(client, who, "post-media", path),
    asset: () => rows<Row>(`SELECT processing_status,moderation_status,purge_status FROM media_assets WHERE storage_path='${path}'`)[0] ?? null };
}
/** The same for a photo that the app's own composer sent: uploaded under an operation first, then published with a post. */
async function composed() {
  const u = person("composer"), operation = randomUUID();
  const sent = await realFetch(`${origin}/media/upload`, { method: "POST", headers: { authorization: `Bearer ${u}`, "content-type": "image/jpeg", "x-composer-operation": operation },
    body: new Uint8Array(await sharp({ create: { width: 300, height: 200, channels: 3, background: "blue" } }).jpeg().toBuffer()) });
  const upload = await sent.json() as Row;
  assert.equal(sent.status, 201, JSON.stringify(upload));
  const path = upload.path as string, made = await call(u, "POST", "/posts", { content: "x", visibility: "public", mediaUrls: [upload.url], mediaType: "image", composerUploadOperationId: operation });
  assert.equal(made.status, 201, got(made));
  assert.match(path, /\/composer-drafts\//);
  const post = made.body.id as string, media = scalar(`SELECT id FROM post_media WHERE post_id='${post}'`);
  await settled();
  return { u, post, media, path, complete: async () => ({ status: 200, body: {} }) as Answer,
    opens: (who: string) => authorizeMediaAccess(client, who, "post-media", path),
    asset: () => rows<Row>(`SELECT processing_status,moderation_status,purge_status FROM media_assets WHERE storage_path='${path}'`)[0] ?? null };
}
const SENT = [["postcard", () => photo(false), /postcard_source_unavailable/], ["composer", composed, /draft_upload_unavailable/]] as const;
/** Closes somebody's account, by its state alone or the way the app does it, and gives back what opens it again. */
async function shut(who: string, how: string): Promise<() => Promise<void>> {
  const ask = async (f: string) => { await settled(); const said = JSON.parse(scalar(`SELECT ${f}`)!) as Row; assert.equal(said.ok, true, `${f}: ${JSON.stringify(said)}`); return said; };
  if (how === "switched off") { await ask(`set_account_self_deactivation('${who}')`); return async () => { await ask(`reactivate_self_deactivated_account('${who}')`); }; }
  if (how === "deletion asked for") {
    const { generation } = await ask(`request_recoverable_account_deletion('${who}')`);
    return async () => { await ask(`recover_deleted_account('${who}','${who}','${generation}','back again')`); };
  }
  await account(who, how);
  return () => account(who, "active");
}
const THREE_DAYS = 3 * 86_400_000;
/** As if everything about these photos had happened `hours` earlier. */
const older = (hours: number, ...media: string[]) => { for (const m of media) exec(`SET session_replication_role=replica;
  UPDATE media_assets SET created_at=created_at-interval '${hours} hours',updated_at=updated_at-interval '${hours} hours' WHERE storage_path=(SELECT storage_path FROM post_media WHERE id='${m}');
  UPDATE post_media SET created_at=created_at-interval '${hours} hours',updated_at=updated_at-interval '${hours} hours' WHERE id='${m}'; RESET session_replication_role`); };
/** Nothing may be under way: `exec` stops this process, and with it what holds the person's row. */
const account = async (who: string, state: string) => { await settled(); exec(`UPDATE profiles SET account_status='${state}' WHERE id='${who}'`); };
async function sweep() { _resetPendingUploadSweepPosition(); return sweepAbandonedPendingUploads(client, { nowMs: Date.now() + THREE_DAYS }); }

function photos() {
  for (const canonical of [true, false]) {
    it(`archiving a post hides its photo and un-archiving shows it again (media_canonical_enabled ${canonical ? "on" : "off"})`, async () => {
      flag("media_canonical_enabled", canonical);
      const t = await photo(false), viewer = person("viewer");
      const done = await t.complete();
      assert.equal(done.status, 200, got(done));
      assert.deepEqual([await t.opens(t.u), await t.opens(viewer)], [true, true]);
      assert.equal((await call(t.u, "POST", `/posts/${t.post}/archive`)).status, 200);
      assert.deepEqual([await t.opens(t.u), await t.opens(viewer)], [true, false]);
      assert.equal((await call(t.u, "PATCH", `/posts/${t.post}`, { status: "active" })).status, 200);
      assert.deepEqual([await t.opens(t.u), await t.opens(viewer)], [true, true]);
      await call(t.u, "POST", `/posts/${t.post}/archive`);
      assert.equal((await call(t.u, "DELETE", `/posts/${t.post}`)).status, 204);
      assert.equal(await t.opens(viewer), false);
      if (canonical) assert.equal(await t.opens(t.u), false);
      assert.equal(t.asset()?.purge_status ?? null, canonical ? "retained" : null, "deleting still withdraws it");
    });
    it(`the original of an abandoned photo is removed, whatever its owner did with it (media_canonical_enabled ${canonical ? "on" : "off"})`, async () => {
      flag("media_canonical_enabled", canonical);
      for (const how of ["nothing", "draft discarded", "post deleted", "photo removed"]) {
        const t = await photo(true);
        storageRefuses = true;
        const failed = await t.complete();
        storageRefuses = false;
        assert.equal(failed.status, 503, got(failed));
        assert.equal(t.asset()?.processing_status ?? null, canonical ? "uploaded" : null);
        const did = how === "draft discarded" ? await call(t.u, "DELETE", `/postcards/${t.post}/draft`) : how === "post deleted" ? await call(t.u, "DELETE", `/posts/${t.post}`)
          : how === "photo removed" ? await call(t.u, "DELETE", `/postcards/${t.post}/media/${t.media}`) : null;
        assert.equal(did === null || did.status < 300, true, `${how}: ${did && got(did)}`);
        for (let i = 0; i < 2; i += 1) await sweep();
        assert.equal(files.has(t.path), false, `${how}: the original with its GPS data is still there`);
      }
    });
    it(`a photo that was finished is not cleaned up (media_canonical_enabled ${canonical ? "on" : "off"})`, async () => {
      flag("media_canonical_enabled", canonical);
      const t = await photo(true);
      assert.equal((await t.complete()).status, 200);
      for (let i = 0; i < 2; i += 1) await sweep();
      assert.equal(files.has(t.path), true);
    });
    it(`a photo that its owner is finishing is not cleaned up (media_canonical_enabled ${canonical ? "on" : "off"})`, async () => {
      flag("media_canonical_enabled", canonical);
      for (const again of [false, true]) {
        const t = await photo(true);
        if (again) { storageRefuses = true; assert.equal((await t.complete()).status, 503); storageRefuses = false; }
        older(3, t.media);
        _resetPendingUploadSweepPosition();
        let swept: unknown;
        whileStoring = async () => { swept = await sweepAbandonedPendingUploads(client); };
        const done = await t.complete();
        assert.ok(swept, "the clean-up ran in between");
        assert.deepEqual([done.status, files.has(t.path), await t.opens(t.u)], [200, true, true], `${again ? "second" : "first"} try: ${got(done)} ${JSON.stringify(swept)}`);
      }
    });
  }
  it("a reported photo can be taken down while its post is archived, and does not come back with it", async () => {
    flag("media_canonical_enabled", true);
    for (const archived of [false, true]) {
      const t = await photo(false), viewer = person("viewer"), report = randomUUID();
      assert.equal((await t.complete()).status, 200);
      const id = scalar(`SELECT id FROM media_assets WHERE storage_path='${t.path}'`);
      exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${report}','${viewer}','media','${id}','${t.u}','inappropriate_content')`);
      if (archived) assert.equal((await call(t.u, "POST", `/posts/${t.post}/archive`)).status, 200);
      const at = `/admin/moderation/reports/${report}/content/media/${id}/removal`, seen = await call(admin, "GET", at);
      assert.equal(seen.status, 200, got(seen));
      const taken = await call(admin, "POST", at, { reason: "not allowed", expected_content_token: seen.body.contentToken, expected_report_token: seen.body.reportToken }, { "idempotency-key": randomUUID() });
      assert.equal(taken.status, 200, `${archived ? "archived" : "active"}: ${got(taken)}`);
      if (archived) assert.equal((await call(t.u, "PATCH", `/posts/${t.post}`, { status: "active" })).status, 200);
      assert.deepEqual([await t.opens(t.u), await t.opens(viewer), t.asset()?.moderation_status, scalar(`SELECT moderation_status FROM post_media WHERE id='${t.media}'`)],
        [false, false, "removed", "rejected"], archived ? "archived" : "active");
    }
  });
  for (const [sent, make, refused] of SENT) {
    it(`a reported photo can be taken down while its owner's account is closed, and stays down when it is open again (${sent})`, async () => {
      flag("media_canonical_enabled", true);
      for (const closed of ["deactivated", "pending_deletion", "switched off", "deletion asked for"]) for (const archived of [false, true]) for (const how of ["report", "review"]) {
        const t = await make(), viewer = person("viewer"), report = randomUUID(), which = `${closed}, ${archived ? "archived" : "active"}, ${how}`;
        assert.equal((await t.complete()).status, 200);
        const id = scalar(`SELECT id FROM media_assets WHERE storage_path='${t.path}'`);
        exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${report}','${viewer}','media','${id}','${t.u}','inappropriate_content')`);
        if (archived) assert.equal((await call(t.u, "POST", `/posts/${t.post}/archive`)).status, 200);
        const back = await shut(t.u, closed);
        if (how === "report") {
          const at = `/admin/moderation/reports/${report}/content/media/${id}/removal`, seen = await call(admin, "GET", at);
          const taken = await call(admin, "POST", at, { reason: "not allowed", expected_content_token: seen.body.contentToken, expected_report_token: seen.body.reportToken }, { "idempotency-key": randomUUID() });
          assert.equal(taken.status, 200, `${which}: ${got(taken)}`);
        } else for (const [action, state] of [["flag", "limited"], ["reject", "rejected"]] as const) {
          const done = await call(admin, "POST", `/admin/media/${t.media}/moderate`, { target: "post_media", action });
          assert.deepEqual([done.status, done.body.canonical, t.asset()?.moderation_status], [200, "applied", state], `${which}: ${got(done)}`);
        }
        await back();
        if (archived) assert.equal((await call(t.u, "PATCH", `/posts/${t.post}`, { status: "active" })).status, 200);
        assert.deepEqual([await t.opens(t.u), await t.opens(viewer), t.asset()?.moderation_status, scalar(`SELECT moderation_status FROM post_media WHERE id='${t.media}'`)],
          [false, false, how === "report" ? "removed" : "rejected", "rejected"], which);
      }
    });
    it(`while its owner's account is closed, the record of a photo can only be closed further (${sent})`, async () => {
      flag("media_canonical_enabled", true);
      const t = await make(), row = `storage_path='${t.path}'`;
      assert.equal((await t.complete()).status, 200);
      const change = (set: string) => psql(`UPDATE media_assets SET ${set} WHERE ${row}`);
      const starts = (state: string) => exec(`SET session_replication_role=replica; UPDATE media_assets SET moderation_status='${state}',processing_status='ready' WHERE ${row}; RESET session_replication_role`);
      for (const closed of ["deactivated", "pending_deletion"]) {
        await account(t.u, closed);
        for (const [from, to] of [["active", "limited"], ["active", "rejected"], ["active", "removed"], ["limited", "limited"], ["limited", "rejected"], ["limited", "removed"], ["rejected", "removed"], ["processing", "rejected"], ["processing", "removed"],
          ...(sent === "composer" ? [["processing", "limited"]] : [])]) {
          starts(from!);
          const done = change(`moderation_status='${to}'`);
          assert.equal(done.status, 0, `${closed}: ${from} to ${to}: ${done.stderr}`);
        }
        for (const [from, set] of [["processing", "moderation_status='active'"], ["limited", "moderation_status='active'"], ["limited", "moderation_status='approved'"], ["rejected", "moderation_status='active'"], ["rejected", "moderation_status='limited'"],
          ...(sent === "postcard" ? [["processing", "moderation_status='limited'"]] : []), ["active", "duration_ms=5"], ["active", "moderation_status='rejected',processing_status='processing'"]]) {
          starts(from!);
          assert.match(change(set!).stderr, refused, `${closed}: ${from}, ${set}`);
        }
        for (const to of ["limited", "rejected"]) {
          starts("removed");
          assert.match(change(`moderation_status='${to}'`).stderr, sent === "postcard" ? /postcard_asset_retired/ : refused, `${closed}: removed to ${to}`);
        }
      }
      const other = await make();
      exec(`SET session_replication_role=replica; DELETE FROM media_assets WHERE storage_path='${other.path}'; RESET session_replication_role`);
      await account(other.u, "deactivated");
      for (const state of ["active", "limited", "rejected"]) assert.match(psql(`INSERT INTO media_assets(owner_user_id,storage_bucket,storage_path,media_type,processing_status,moderation_status) VALUES('${other.u}','post-media','${other.path}','image','uploaded','${state}')`).stderr,
        refused, `a new record, ${state}`);
    });
    it(`a removal that meets the owner closing the account still takes the photo down (${sent})`, async () => {
      flag("media_canonical_enabled", true);
      const t = await make(), viewer = person("viewer"), report = randomUUID();
      assert.equal((await t.complete()).status, 200);
      const id = scalar(`SELECT id FROM media_assets WHERE storage_path='${t.path}'`), at = `/admin/moderation/reports/${report}/content/media/${id}/removal`;
      exec(`INSERT INTO moderation_reports(id,reporter_id,subject_type,subject_id,subject_user_id,category) VALUES('${report}','${viewer}','media','${id}','${t.u}','inappropriate_content')`);
      const seen = await call(admin, "GET", at);
      await settled();
      const { answer } = await whileOpen(`UPDATE profiles SET account_status='deactivated' WHERE id='${t.u}'`, () => call(admin, "POST", at,
        { reason: "not allowed", expected_content_token: seen.body.contentToken, expected_report_token: seen.body.reportToken }, { "idempotency-key": randomUUID() }));
      assert.deepEqual([answer.status, t.asset()?.moderation_status, scalar(`SELECT moderation_status FROM post_media WHERE id='${t.media}'`)], [200, "removed", "rejected"], got(answer));
    });
  }
  it("the composer's guard lets nothing but a lower state through for a closed account, also for a stamped recording", async () => {
    flag("media_canonical_enabled", true);
    const t = await composed(), stamped = `${t.u}/capture-stamps/${randomUUID()}.mp4`;
    exec(`INSERT INTO media_assets(owner_user_id,uploader_user_id,storage_bucket,storage_path,media_type,mime_type,processing_status,moderation_status,width,height) VALUES('${t.u}','${t.u}','post-media','${stamped}','video','video/mp4','ready','active',300,200)`);
    await account(t.u, "deactivated");
    for (const path of [t.path, stamped]) {
      const change = (set: string) => psql(`UPDATE media_assets SET ${set} WHERE storage_path='${path}'`);
      assert.match(change(`moderation_status='removed',storage_path='${path}.x'`).stderr, /draft_upload_unavailable/, "another file");
      assert.match(change("processing_status='failed'").stderr, /draft_upload_unavailable/);
      exec(`SET session_replication_role=replica; UPDATE media_assets SET deleted_at=now() WHERE storage_path='${path}'; RESET session_replication_role`);
      assert.match(change("moderation_status='removed',deleted_at=NULL").stderr, /draft_upload_unavailable/, "a deleted record does not come back");
      exec(`SET session_replication_role=replica; UPDATE media_assets SET deleted_at=NULL WHERE storage_path='${path}'; RESET session_replication_role`);
      const done = change("moderation_status='removed'");
      assert.equal(done.status, 0, done.stderr);
    }
  });
  it("the media review decides about the photo of an archived post, and both records follow", async () => {
    flag("media_canonical_enabled", true);
    const t = await photo(false), viewer = person("viewer");
    assert.equal((await t.complete()).status, 200);
    assert.equal((await call(t.u, "POST", `/posts/${t.post}/archive`)).status, 200);
    for (const [action, state] of [["flag", "limited"], ["approve", "active"], ["reject", "rejected"]] as const) {
      const done = await call(admin, "POST", `/admin/media/${t.media}/moderate`, { target: "post_media", action });
      assert.deepEqual([done.status, done.body.canonical, t.asset()?.moderation_status], [200, "applied", state], got(done));
    }
    assert.equal((await call(t.u, "PATCH", `/posts/${t.post}`, { status: "active" })).status, 200);
    assert.equal(await t.opens(viewer), false);
  });
  it("a photo whose post is archived while it is being finished is there again with the post", async () => {
    flag("media_canonical_enabled", true);
    const t = await photo(false), viewer = person("viewer");
    let put: Answer | undefined;
    whileStoring = async () => { put = await call(t.u, "POST", `/posts/${t.post}/archive`); };
    const done = await t.complete();
    assert.deepEqual([put?.status, done.status, t.asset()?.processing_status], [200, 200, "ready"], got(done));
    assert.deepEqual([await t.opens(t.u), await t.opens(viewer)], [true, false]);
    assert.equal((await call(t.u, "PATCH", `/posts/${t.post}`, { status: "active" })).status, 200);
    assert.deepEqual([await t.opens(t.u), await t.opens(viewer)], [true, true]);
  });
  it("only a post that still exists lets its photo's record change, and only one that is out takes a new one", async () => {
    flag("media_canonical_enabled", true);
    const t = await photo(false);
    assert.equal((await t.complete()).status, 200);
    const post = (set: string) => exec(`SET session_replication_role=replica; UPDATE posts SET ${set} WHERE id='${t.post}'; RESET session_replication_role`);
    const change = () => psql(`UPDATE media_assets SET moderation_status='limited' WHERE storage_path='${t.path}'`);
    const anew = () => psql(`INSERT INTO media_assets(owner_user_id,storage_bucket,storage_path,media_type,processing_status,moderation_status,width,height) VALUES('${t.u}','post-media','${t.path}','image','ready','active',300,200) ON CONFLICT DO NOTHING`);
    for (const status of ["active", "hidden", "reported"]) {
      post(`status='${status}'`);
      assert.equal(change().status, 0, `${status}: ${change().stderr}`);
      if (status !== "active") assert.match(anew().stderr, /postcard_source_unavailable/, status);
    }
    for (const gone of ["status='deleted'", "status='hidden',deleted_at=now()"]) {
      post(gone);
      assert.match(change().stderr, /postcard_source_unavailable/, gone);
    }
  });
  it("the database gives a waiting photo to the clean-up only when nobody can be finishing it", async () => {
    flag("media_canonical_enabled", true);
    const t = await photo(true), before = "now()-interval '150 minutes'";
    storageRefuses = true;
    assert.equal((await t.complete()).status, 503);
    storageRefuses = false;
    const taken = () => scalar(`SELECT withdraw_postcard_media('${t.u}','${t.post}','${t.media}',NULL,${before})`);
    const at = (table: string, where: string, hours: number, more = "") => exec(`SET session_replication_role=replica; UPDATE ${table} SET created_at=now()-interval '${hours} hours',updated_at=now()-interval '${hours} hours'${more} WHERE ${where}; RESET session_replication_role`);
    const record = `storage_path='${t.path}'`, source = `id='${t.media}'`;
    at("post_media", source, 3);
    assert.equal(taken(), "f", "its record is a moment old: an earlier server is storing the cleaned copy");
    at("media_assets", record, 3, ",processing_status='ready'");
    assert.equal(taken(), "f", "its record got past the first step");
    at("media_assets", record, 3, `,processing_status='removed',recovery_snapshot='{"processing_status":"ready"}'`);
    assert.equal(taken(), "f", "it had got past it before it was removed");
    at("media_assets", record, 3, ",processing_status='uploaded',recovery_snapshot=NULL");
    at("post_media", source, 2);
    assert.equal(taken(), "f", "somebody was here two hours ago");
    at("post_media", source, 3);
    assert.equal(taken(), "t");
  });
}

for (const withMigration of [false, true]) {
  describe(`${withMigration ? "with" : "without"} 4481`, { skip, concurrency: false }, () => {
    const copy = `moments_media_${withMigration ? "with" : "without"}_${process.pid}`;
    before(async () => { await open(copy, withMigration); });
    after(async () => { await close(copy); });
    beforeEach(() => { _resetRateLimit(); files.clear(); storageRefuses = false; whileStoring = null; meeting = null; });
    describe("Shared Moments", () => moments(withMigration));
    describe("hidden gems", gems);
    describe("Trails", trails);
    describe("fresh views", views);
    describe("posts and comments", posts);
    if (withMigration) describe("photos", photos);
  });
}

describe("4481 itself", { skip, concurrency: false }, () => {
  const copy = `moments_media_file_${process.pid}`;
  const texts = () => scalar(`SELECT md5(string_agg(md5(pg_get_functiondef(p.oid)),',' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p WHERE prokind='f' AND pronamespace='public'::regnamespace`);
  const ready = () => scalar("SELECT public.postcard_canonical_lifecycle_ready()");
  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    if (installed()) run(ROLLBACK);
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });
  it("applies, applies again, is undone to the same texts, and keeps the rows and the readiness of the photos", () => {
    const owner = seedUser("momentowner"), guest = seedUser("momentguest"), m = randomUUID(), p = place();
    exec(`INSERT INTO shared_moments(id,owner_id,place_id,title,status,archived_at) VALUES('${m}','${owner}','${p}','Old','archived',now());
      INSERT INTO shared_moment_memberships(moment_id,user_id,status) VALUES('${m}','${guest}','accepted');
      INSERT INTO shared_moment_contributions(moment_id,contributor_id,caption,status) VALUES('${m}','${guest}','Low tide','pending')`);
    const held = () => rows(`SELECT m.status,c.status AS part,c.caption FROM shared_moment_memberships m JOIN shared_moment_contributions c USING (moment_id) WHERE m.moment_id='${m}'`);
    const [was, asBefore, rowsBefore] = [ready(), texts(), held()];
    run(MIGRATION);
    const applied = texts();
    assert.notEqual(applied, asBefore);
    run(MIGRATION);
    assert.deepEqual([texts(), ready(), held()], [applied, was, rowsBefore]);
    exec(`UPDATE shared_moment_memberships SET updated_at=now(),status=status WHERE moment_id='${m}'; UPDATE shared_moment_contributions SET status='approved' WHERE moment_id='${m}'; UPDATE shared_moment_contributions SET status='pending' WHERE false`);
    assert.match(psql(`INSERT INTO shared_moment_memberships(moment_id,user_id,status) VALUES('${m}','${owner}','invited')`).stderr, /shared_moment_closed/);
    exec(`DELETE FROM shared_moment_contributions WHERE moment_id='${m}'`);
    run(ROLLBACK);
    assert.deepEqual([texts(), ready()], [asBefore, was]);
    assert.match(psql(ROLLBACK).stderr, /4481 is not installed/);
    run(MIGRATION);
    assert.equal(texts(), applied);
  });
  it("refuses another text of the composer's guard, and changes nothing then", () => {
    if (installed()) run(ROLLBACK);
    const known = one("SELECT pg_get_functiondef('public.guard_composer_media_asset_write()'::regprocedure) AS text").text as string;
    exec(known.replace("  -- Serialize with", "  -- another text\n  -- Serialize with"));
    const was = texts();
    assert.match(psql(MIGRATION).stderr, /PRECONDITION FAILED \(4481\): public\.guard_composer_media_asset_write\(\) is not a text/);
    assert.deepEqual([texts(), installed()], [was, false]);
    exec(known);
    run(MIGRATION);
  });
  it("refuses a text it does not know, and changes nothing then", () => {
    exec(`CREATE OR REPLACE FUNCTION public.shared_moment_still_open() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
    assert.match(psql(MIGRATION).stderr, /PRECONDITION FAILED \(4481\)/);
    assert.match(psql(ROLLBACK).stderr, /is not the text of 4481/);
  });
});

/**
 * Chats: the same request again has one effect, a late answer does not undo the one before it, and every way of writing
 * asks the same rules. Over HTTP through the real routes and PostgreSQL, on two structures:
 *
 *   without 4476   a copy of the database this suite is given, with 4476 taken out where it is installed
 *   with 4476      every check, also those that only the database can hold
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after everything
 * it has read. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions. PostgREST is postgrestSqlBridge,
 * and stored files are a list of names here. Synthetic people; the copies are dropped afterwards.
 */
import { reverseDecisionFollowup } from "./reverseDecisionFollowup.js";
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
import { _setTestFetch } from "../../lib/push.js";
import { SEND_LIMITS, SEND_WINDOW_MS } from "../../domain/telegraph/policies/sendRateLimit.js";
import { sendLimiterId } from "../../domain/telegraph/policies/messageDoorPolicy.js";
import { _resetRateLimit, checkRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { subscribe } from "../../lib/telegraphEvents.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = "../../migrations/4476_telegraph_repeats_and_group_host.sql";
const ROLLBACK = "../../../../../db/rollback/2026-12-28-4476-telegraph-repeats-and-group-host-rollback.sql";
const installed = () => scalar("SELECT to_regprocedure('public.telegraph_keep_group_host(uuid)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", picture: Buffer;
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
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
  assert.ok(other, `the first request never sent ${at}: ${got(mine)}`);
  return [mine, await other];
}
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

/** Waits until `n` others in this database wait for a lock. */
async function waiting(n: number): Promise<void> {
  for (let tries = 0; Number(scalar("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()")) < n; tries += 1) {
    assert.ok(tries < 200, `fewer than ${n} wait for a lock`);
    await new Promise((ok) => setTimeout(ok, 5));
  }
}
/** Starts one after the other while `locks` are held, so that each has taken what it can get, and then lets all of them go on. */
async function linedUp<T>(locks: string, ...starts: Array<() => Promise<T>>): Promise<T[]> {
  const gate = await pool.connect(), running: Promise<T>[] = [];
  try {
    await gate.query(`BEGIN; ${locks}`);
    for (const start of starts) { const p = start(); p.catch(() => {}); running.push(p); await waiting(running.length); }
  } finally { await gate.query("COMMIT"); gate.release(); }
  return Promise.all(running);
}
/** Two transactions that are open together. The second one has to wait for the first. Returns what each of them read. */
async function openTogether(first: string, second: string): Promise<[any, any]> {
  const [p, q] = [await pool.connect(), await pool.connect()];
  try {
    await p.query("BEGIN"); await q.query("BEGIN");
    const one1 = last(await p.query(first)), later = q.query(second);
    later.catch(() => {});
    await waiting(1);
    await p.query("COMMIT");
    const two = last(await later);
    await q.query("COMMIT");
    return [Object.values(one1.rows[0] ?? {})[0], Object.values(two.rows[0] ?? {})[0]];
  } finally { await p.query("ROLLBACK"); await q.query("ROLLBACK"); p.release(); q.release(); }
}
/** The names of the events that reach somebody's open app from now on. */
function heardBy(who: string): string[] { const events: string[] = []; subscribe(who, (e) => { events.push(e.type); }); return events; }

const SWITCHES = ["telegraph_forwarding_enabled", "telegraph_group_controls_enabled", "telegraph_dm_group_formation_enabled", "telegraph_live_references_enabled",
  "telegraph_message_kernel_enabled", "telegraph_idempotent_send_enabled", "intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live", "MEDIA_UPLOAD_ENABLED"];
const turn = (flag: string, on: boolean) => { exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`); invalidateFlagsCache(); };

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (!withMigration && installed()) {
    reverseDecisionFollowup(copy, 4499);
    run(file(ROLLBACK));
  } else if (withMigration) {
    if (!installed()) run(file(MIGRATION));
    run(file("../../migrations/4499_telegraph_host_eligibility.sql"));
  }
  for (const flag of SWITCHES) turn(flag, true);
  turn("disable_messaging", false); turn("disable_intel_live_labels", false); turn("telegraph_outbox_fanout_enabled", false);
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://telegraph-decisions.invalid", tokens: () => signedIn });
  picture = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#336699" } }).jpeg().toBuffer();
  Object.defineProperty(bridge.client, "storage", { configurable: true, value: { from: () => ({
    download: async () => ({ data: new Blob([new Uint8Array(picture)]), error: null }),
    upload: async (path: string) => ({ data: { path }, error: null }),
    remove: async () => ({ data: [], error: null }),
  }) } });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {}, child() { return this; } }; next(); });
  for (const name of ["messaging", "groupChat", "telegraphForward", "telegraphGroups", "telegraphLifecycle", "telegraphLiveReferences", "telegraphCoordination", "blocks"]) {
    app.use("/api", (await import(`../../routes/${name}.js`)).default);
  }
  app.use("/api", (await import("../../server/telegraph/commandRoute.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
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
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label = "chat") => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  _resetRateLimit();
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const is = (a: Answer, status: number) => { assert.equal(a.status, status, got(a)); return a.body; };
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));

function direct(a: string, b: string): string {
  const t = randomUUID();
  exec(`INSERT INTO message_threads(id,thread_type,created_by) VALUES('${t}','direct','${a}'); INSERT INTO message_thread_members(thread_id,user_id) VALUES('${t}','${a}'),('${t}','${b}')`);
  return t;
}
/** The first one is the host; each member came a day after the one before. */
function group(host: string, ...members: string[]): string {
  const t = randomUUID();
  exec(`INSERT INTO message_threads(id,thread_type,created_by,title) VALUES('${t}','group','${host}','G');
    INSERT INTO message_thread_members(thread_id,user_id,role,joined_at) VALUES('${t}','${host}','admin',now()-interval '30 days')${members.map((m, i) => `,('${t}','${m}','member',now()-interval '${20 - i} days')`).join("")}`);
  return t;
}
const say = (who: string, t: string, body: string, clientId = randomUUID()) => call(who, "POST", `/threads/${t}/messages`, { body, clientId, idempotencyKey: clientId });
const sent = async (who: string, t: string, body: string) => String(is(await say(who, t, body), 201).id);
const block = (who: string, whom: string) => call(who, "POST", `/users/${whom}/block`, {});
const host = (t: string) => rows<Row>(`SELECT user_id FROM message_thread_members WHERE thread_id='${t}' AND role='admin' AND left_at IS NULL`).map((r) => r.user_id);
const INSERTS_MESSAGE = /INSERT INTO public\."messages"/, UPDATES_MESSAGE = /UPDATE public\."messages"/;

// ── Sending ──────────────────────────────────────────────────────────────────

function sending() {
  it("both people can write in an encrypted chat, and only the cipher text is stored and read", async () => {
    const [a, b] = [person(), person()], t = direct(a, b);
    exec(`UPDATE message_threads SET is_e2ee=true WHERE id='${t}'`);
    const key = randomUUID(), send = (who: string, ciphertext: string, clientId = randomUUID()) => call(who, "POST", `/threads/${t}/messages`, { ciphertext, clientId, idempotencyKey: clientId });
    const first = is(await send(a, "c2VjcmV0", key), 201);
    assert.equal(first.body, null);
    const again = is(await send(a, "b3RoZXI=", key), 200);
    assert.equal(again.id, first.id);
    is(await send(b, "YW5zd2Vy"), 201);
    assert.deepEqual(rows(`SELECT body,ciphertext FROM messages WHERE thread_id='${t}' ORDER BY sequence`), [{ body: "", ciphertext: "c2VjcmV0" }, { body: "", ciphertext: "YW5zd2Vy" }]);
    const read = is(await call(b, "GET", `/threads/${t}/messages`), 200).messages as Row[];
    assert.deepEqual(read.map((m) => m.ciphertext).sort(), ["YW5zd2Vy", "c2VjcmV0"]);
    is(await say(a, t, "plain"), 400);
    // Null says that there is something to read in the chat. The cipher text stays there.
    is(await call(b, "POST", `/threads/${t}/messages/${first.id}/save`, {}), 201);
    const saved = is(await call(b, "GET", "/me/saved-messages"), 200).saved as Row[];
    assert.deepEqual(saved.map((m) => [m.messageId, m.body]), [[first.id, null]]);
    assert.doesNotMatch(JSON.stringify(saved), /c2VjcmV0|cipher/i);
  });
  it("a message that was corrected on another device is found again by the first one, with the corrected text", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), key = randomUUID();
    const m = is(await say(a, t, "original", key), 201);
    is(await say(a, t, "something else", key), 409);
    is(await call(a, "PATCH", `/threads/${t}/messages/${m.id}`, { body: "corrected" }), 200);
    const again = is(await say(a, t, "original", key), 200);
    assert.deepEqual([again.id, again.body, again.idempotentReplay], [m.id, "corrected", true]);
    assert.ok(again.editedAt);
    // Another kind of message under the same id is still another message.
    is(await call(a, "POST", `/threads/${t}/messages`, { body: "original", clientId: key, idempotencyKey: key, replyToId: m.id }), 409);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 1);
  });
  it("a photo whose caption was corrected is found again by the first one, with the corrected caption", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), clientId = randomUUID();
    const send = (body: string, id = clientId) => call(a, "POST", `/threads/${t}/media`, { mediaUrl: `post-media/${a}/x.jpg`, mediaType: "image", body, clientId: id });
    const m = is(await send("original"), 201);
    is(await send("something else"), 409);
    is(await call(a, "PATCH", `/threads/${t}/messages/${m.id}`, { body: "corrected" }), 200);
    const again = is(await send("original"), 200);
    assert.deepEqual([again.id, again.body], [m.id, "corrected"]);
    assert.ok(again.editedAt);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 1);
  });
}

// ── Reading ──────────────────────────────────────────────────────────────────

function reading() {
  /** Reads a chat back to its start as the app does: the time (and number) of the oldest message it has is where it goes on. */
  async function pages(who: string, t: string, limit: number): Promise<string[][]> {
    const all: string[][] = [];
    for (let from = ""; all.length < 20;) {
      const page = is(await call(who, "GET", `/threads/${t}/messages?withSequence=1&limit=${limit}${from}`), 200).messages as Row[];
      if (page.length === 0) break;
      all.push(page.map((m) => m.body));
      const oldest = page.at(-1)!;
      from = `&before=${encodeURIComponent(oldest.createdAt)}${oldest.sequence == null ? "" : `&beforeSequence=${oldest.sequence}`}`;
    }
    return all;
  }
  it("messages that carry the same time are neither missed nor shown twice at the edge of a page", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), at = [1, 2, 3, 3, 3, 4, 5], names = at.map((_, i) => `m${i}`);
    exec(`INSERT INTO messages(thread_id,sender_id,body,created_at) VALUES ${at.map((s, i) => `('${t}','${i % 2 ? a : b}','m${i}',now()+interval '${s} seconds')`).join(",")}`);
    for (const limit of [3, 4, 5, 6, 7, 50]) {
      const read = await pages(a, t, limit);
      assert.deepEqual(read.flat().sort(), names, `pages of ${limit}: ${JSON.stringify(read)}`);
      // The app takes no more from a page than it asked for.
      assert.ok(read.every((page) => page.length <= limit), JSON.stringify(read));
    }
    // More of one time than a page holds: they come together, because the next page can only begin before that time.
    for (const limit of [1, 2]) assert.deepEqual((await pages(a, t, limit)).flat().sort(), names, `pages of ${limit}`);
    // Whoever came later is shown only their own of these, also when a whole time is read.
    const FLAG = "telegraph_history_bound_enabled", was = scalar(`SELECT enabled FROM feature_flags WHERE flag='${FLAG}'`) === "t";
    exec(`UPDATE message_thread_members SET visible_from_at=now()+interval '1 minute' WHERE thread_id='${t}' AND user_id='${a}'`);
    turn(FLAG, true);
    try { for (const limit of [1, 3]) assert.deepEqual((await pages(a, t, limit)).flat().sort(), ["m1", "m3", "m5"]); } finally { turn(FLAG, was); }
  });
  it("an app that goes back by time misses nothing at the edge of a page either, while chats are ordered by sequence", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), at = [1, 2, 3, 3, 3, 5, 4], names = at.map((_, i) => `m${i}`);
    // One start for all of them, after both joined: what was said before that is not for them where telegraph_history_bound_enabled is on.
    const start = scalar("SELECT date_trunc('second',now())+interval '1 second'");
    for (const [i, s] of at.entries()) exec(`INSERT INTO messages(thread_id,sender_id,body,created_at) VALUES ('${t}','${i % 2 ? a : b}','m${i}',timestamptz '${start}'+interval '${s} seconds')`);
    const FLAG = "telegraph_sequence_state_enabled", was = scalar(`SELECT enabled FROM feature_flags WHERE flag='${FLAG}'`) === "t";
    const back = async (limit: number) => {
      const all: string[] = [];
      for (let from = "", n = 0; n < 20; n++) {
        const page = is(await call(a, "GET", `/threads/${t}/messages?limit=${limit}${from}`), 200).messages as Row[];
        if (page.length === 0) break;
        all.push(...page.map((m) => m.body));
        from = `&before=${encodeURIComponent(page.at(-1)!.createdAt)}`;
      }
      return all.sort();
    };
    turn(FLAG, true);
    try {
      assert.deepEqual(rows<Row>(`SELECT sequence FROM messages WHERE thread_id='${t}' ORDER BY body`).map((m) => Number(m.sequence)), [1, 2, 3, 4, 5, 6, 7]);
      for (const limit of [1, 2, 3, 4, 50]) assert.deepEqual(await back(limit), names, `pages of ${limit}`);
      exec(`UPDATE message_thread_members SET visible_from_sequence=4,visible_until_sequence=6 WHERE thread_id='${t}' AND user_id='${a}'`);
      for (const limit of [1, 2, 50]) assert.deepEqual(await back(limit), ["m1", "m3", "m4", "m5"], `pages of ${limit}`);
    } finally { turn(FLAG, was); }
  });
}

// ── Editing, deleting, unsending ─────────────────────────────────────────────

const EDITS: Array<[string, (t: string, m: string) => string]> = [["in the chat", (t, m) => `/threads/${t}/messages/${m}`], ["by the older address", (_t, m) => `/messages/${m}`]];

function changing() {
  for (const [name, path] of EDITS) {
    it(`an edit ${name} that comes after the message was deleted or unsent is refused and brings no text back`, async () => {
      const [a, b] = [person(), person()], t = direct(a, b);
      for (const withdraw of [(m: string) => call(a, "DELETE", `/messages/${m}`), (m: string) => call(a, "POST", `/threads/${t}/messages/${m}/unsend`, {})]) {
        const m = await sent(a, t, "first words");
        const [late, gone] = await during(UPDATES_MESSAGE, () => call(a, "PATCH", path(t, m), { body: "second words" }), () => withdraw(m));
        is(gone, 200);
        assert.equal(late.status, 400, got(late));
        assert.equal(late.body.message, "Cannot edit a deleted message");
        assert.deepEqual(one(`SELECT body,deleted_at IS NOT NULL AS gone,edited_at FROM messages WHERE id='${m}'`), { body: "", gone: true, edited_at: null });
        assert.equal(count(`message_edits WHERE message_id='${m}'`), 0);
      }
    });
    it(`somebody who may not write may not speak by an edit ${name} either`, async () => {
      const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "hello");
      is(await block(b, a), 200);
      const text = await say(a, t, "new"), edit = await call(a, "PATCH", path(t, m), { body: "you cannot block me" });
      is(text, 403);
      assert.deepEqual([edit.status, edit.body.message], [403, text.body.message], got(edit));
      const [h, u, o] = [person(), person(), person()], g = group(h, u, o), x = await sent(u, g, "ok"), y = await sent(o, g, "fine");
      is(await call(h, "POST", `/threads/${g}/moderation/${u}/mute`, { minutes: 60 }), 200);
      is(await call(h, "PUT", `/threads/${g}/controls`, { linkPolicy: "hosts_only", slowModeSeconds: 600 }), 200);
      is(await call(u, "PATCH", path(g, x), { body: "still talking" }), 403);
      is(await call(o, "PATCH", path(g, y), { body: "see https://example.org/x" }), 403);
      // Correcting a word is not a new message: slow mode does not count it.
      is(await call(o, "PATCH", path(g, y), { body: "fine then" }), 200);
      assert.deepEqual(rows<Row>(`SELECT body FROM messages WHERE id IN ('${m}','${x}','${y}') ORDER BY body`).map((r) => r.body), ["fine then", "hello", "ok"]);
      turn("telegraph_group_controls_enabled", false);
      try { is(await call(u, "PATCH", path(g, x), { body: "allowed again" }), 200); } finally { turn("telegraph_group_controls_enabled", true); }
    });
    it(`an edit ${name} is possible in an archived chat, and not past a block`, async () => {
      const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "hello");
      exec(`UPDATE message_threads SET status='archived' WHERE id='${t}'`);
      is(await call(a, "PATCH", path(t, m), { body: "hello there" }), 200);
      is(await block(b, a), 200);
      is(await call(a, "PATCH", path(t, m), { body: "you cannot block me" }), 403);
      assert.equal(scalar(`SELECT body FROM messages WHERE id='${m}'`), "hello there");
    });
  }
  it("deleting or unsending again says again that the message is gone, and somebody else learns nothing", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "oops"), n = await sent(a, t, "oops too");
    const deleted = is(await call(a, "DELETE", `/messages/${m}`), 200);
    assert.deepEqual(is(await call(a, "DELETE", `/messages/${m}`), 200), deleted);
    assert.equal((await call(b, "DELETE", `/messages/${m}`)).status, 403);
    const unsend = () => call(a, "POST", `/threads/${t}/messages/${n}/unsend`, {}), first = is(await unsend(), 200), again = is(await unsend(), 200);
    assert.equal(again.unsentAt, first.unsentAt);
    is(await call(a, "POST", `/threads/${t}/messages/${m}/unsend`, {}), 409);
    is(await call(a, "DELETE", `/messages/${n}`), 200);
  });
  it("two deletions at once both succeed", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "oops"), gone = () => call(a, "DELETE", `/messages/${m}`);
    await settled();
    const heard = heardBy(b), when = () => one(`SELECT deleted_at,unsent_at FROM messages WHERE id='${m}'`);
    const [late, stored] = await during(UPDATES_MESSAGE, gone, async () => { is(await gone(), 200); return when(); });
    is(late, 200);
    assert.deepEqual(when(), stored, "the first time stays");
    await settled();
    assert.deepEqual(heard, ["message.deleted"], "the others are told once");
  });
  it("the others hear once that a message is gone, however often it is asked for", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "oops"), n = await sent(a, t, "oops too");
    await settled();
    const heard = heardBy(b);
    for (let i = 0; i < 2; i += 1) { is(await call(a, "DELETE", `/messages/${m}`), 200); await settled(); }
    for (let i = 0; i < 2; i += 1) { is(await call(a, "POST", `/threads/${t}/messages/${n}/unsend`, {}), 200); await settled(); }
    assert.deepEqual(heard, ["message.deleted", "message.unsent"]);
  });
  it("a deletion that comes after the message was unsent leaves it unsent", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), m = await sent(a, t, "oops"), when = () => one(`SELECT deleted_at,unsent_at FROM messages WHERE id='${m}'`);
    const [late, stored] = await during(UPDATES_MESSAGE, () => call(a, "DELETE", `/messages/${m}`), async () => { is(await call(a, "POST", `/threads/${t}/messages/${m}/unsend`, {}), 200); return when(); });
    is(late, 200);
    assert.deepEqual(when(), stored);
  });
}

// ── Requests ─────────────────────────────────────────────────────────────────

function requests() {
  const ask = (a: string, b: string) => call(a, "POST", `/users/${b}/message-request`, { message: "Hi" });
  const id = (a: Answer) => String(a.body.request?.id ?? a.body.requestId ?? a.body.id);
  it("closed requests do not stop a new one, and a second one while the first is open is the same", async () => {
    const [a, b] = [person(), person()];
    for (let round = 0; round < 3; round += 1) {
      const first = await ask(a, b);
      is(first, 201);
      const again = await ask(a, b);
      assert.equal(again.status < 300, true, got(again));
      assert.equal(count(`message_requests WHERE sender_id='${a}' AND status='pending'`), 1);
      is(await call(a, "POST", `/message-requests/${id(first)}/cancel`, {}), 200);
    }
  });
  it("somebody who has declined twice is not asked again, and that is said", async () => {
    const [a, b] = [person(), person()];
    for (let round = 0; round < 2; round += 1) is(await call(b, "POST", `/message-requests/${id(await ask(a, b))}/decline`, {}), 200);
    const third = await ask(a, b);
    assert.equal(third.status, 403, got(third));
    assert.doesNotMatch(third.body.message, /declin|block/i);
    assert.equal(count(`message_requests WHERE sender_id='${a}'`), 2);
    // The other way round it is their own decision.
    is(await ask(b, a), 201);
  });
  it("after a refusal one more request reaches the person, whatever becomes of it", async () => {
    const [a, b] = [person(), person()], cancel = async (r: Answer) => is(await call(a, "POST", `/message-requests/${id(r)}/cancel`, {}), 200);
    await cancel(await ask(a, b)); // before the refusal: does not count
    is(await call(b, "POST", `/message-requests/${id(await ask(a, b))}/decline`, {}), 200);
    const heard = heardBy(b), asked = () => heard.filter((e) => e === "request.created").length;
    // Two at once, of which one is taken back before the other is stored, are not two more.
    const [late, one1] = await during(/INSERT INTO public\."message_requests"/, () => ask(a, b), async () => { const r = await ask(a, b); is(r, 201); await cancel(r); return r; });
    assert.equal(late.status, 403, got(late));
    assert.doesNotMatch(late.body.message, /declin|block/i);
    assert.notEqual(id(one1), "undefined");
    is(await ask(a, b), 403);
    await settled();
    assert.equal(asked(), 1);
    assert.equal(count(`message_requests WHERE sender_id='${a}' AND status='pending'`), 0);
  });
  it("a request that was on its way before everything else is asked about the others as well", async () => {
    const act = async (who: string, what: string, r: Answer) => { is(r, 201); is(await call(who, "POST", `/message-requests/${id(r)}/${what}`, {}), 200); };
    const [a, b, c] = [person(), person(), person()], heard = heardBy(b), INSERTS = /INSERT INTO public\."message_requests"/;
    const [late] = await during(INSERTS, () => ask(a, b), async () => { await act(b, "decline", await ask(a, b)); await act(a, "cancel", await ask(a, b)); });
    assert.equal(late.status, 403, got(late));
    await settled();
    assert.equal(heard.filter((e) => e === "request.created").length, 2);
    const [fourth] = await during(INSERTS, () => ask(a, c), async () => { for (let i = 0; i < 3; i += 1) await act(a, "cancel", await ask(a, c)); });
    assert.equal(fourth.status, 429, got(fourth));
    assert.equal(count(`message_requests WHERE sender_id='${a}' AND status='pending'`), 0);
  });
  it("sending and taking back again and again has an end for the day", async () => {
    const [a, b] = [person(), person()], round = async () => is(await call(a, "POST", `/message-requests/${id(await ask(a, b))}/cancel`, {}), 200);
    for (let i = 0; i < 3; i += 1) await round();
    is(await ask(a, b), 429);
    assert.equal(count(`message_requests WHERE sender_id='${a}'`), 3);
    is(await ask(a, person()), 201);
    exec(`UPDATE message_requests SET created_at=created_at-interval '1 day' WHERE sender_id='${a}'`);
    is(await ask(a, b), 201);
  });
  it("two requests at once are one, and both are told that it was sent", async () => {
    const [a, b] = [person(), person()];
    const [late, first] = await during(/INSERT INTO public\."message_requests"/, () => ask(a, b), () => ask(a, b));
    is(first, 201);
    assert.equal(late.status < 300, true, got(late));
    assert.equal(id(late), id(first));
    assert.equal(count(`message_requests WHERE sender_id='${a}'`), 1);
  });
  it("declining or cancelling again gives the first answer, and the other decision is still refused", async () => {
    for (const [what, word] of [["decline", "cancel"], ["cancel", "decline"]] as const) {
      const [a, b] = [person(), person()], r = id(await ask(a, b)), who = { decline: b, cancel: a };
      const act = () => call(who[what], "POST", `/message-requests/${r}/${what}`, {});
      const first = is(await act(), 200);
      assert.deepEqual(is(await act(), 200), first);
      assert.equal((await call(who[word], "POST", `/message-requests/${r}/${word}`, {})).status, 400);
      assert.equal((await call(person(), "POST", `/message-requests/${r}/${what}`, {})).status >= 400, true);
      const [c, d] = [person(), person()], q = id(await ask(c, d)), both = () => call({ decline: d, cancel: c }[what], "POST", `/message-requests/${q}/${what}`, {});
      const [late, early] = await during(/UPDATE public\."message_requests"/, both, both);
      is(early, 200); is(late, 200);
    }
  });
}

// ── Groups ───────────────────────────────────────────────────────────────────

function groups(withMigration: boolean) {
  const controls = (who: string, t: string, body: Row) => call(who, "PUT", `/threads/${t}/controls`, body);
  const WRITES_CONTROLS = /(INSERT INTO|UPDATE) public\."telegraph_thread_controls"/, WRITES_MUTE = /(INSERT INTO|UPDATE) public\."telegraph_thread_member_mutes"/;
  it("two changes of the settings at once both hold", async () => {
    const [h, u] = [person(), person()], g = group(h, u);
    const [slow, media] = await during(WRITES_CONTROLS, () => controls(h, g, { slowModeSeconds: 60 }), () => controls(h, g, { mediaPolicy: "hosts_only" }));
    is(slow, 200); is(media, 200);
    assert.deepEqual([slow.body.controls.slowModeSeconds, slow.body.controls.mediaPolicy], [60, "hosts_only"], got(slow));
    is(await controls(h, g, { postingPolicy: "hosts_only" }), 200);
    const [late, everyone] = await during(WRITES_CONTROLS, () => controls(h, g, { slowModeSeconds: 0 }), () => controls(h, g, { postingPolicy: "everyone" }));
    is(late, 200); is(everyone, 200);
    assert.deepEqual(one(`SELECT slow_mode_seconds,posting_policy,media_policy,link_policy FROM telegraph_thread_controls WHERE thread_id='${g}'`),
      { slow_mode_seconds: 0, posting_policy: "everyone", media_policy: "hosts_only", link_policy: "everyone" });
    // Nothing sent, nothing changed.
    assert.equal(is(await controls(h, g, {}), 200).controls.mediaPolicy, "hosts_only");
  });
  it("muting twice at once works, and the answer is what is stored", async () => {
    const [h, u] = [person(), person()], g = group(h, u), at = `/threads/${g}/moderation/${u}/mute`, mute = () => call(h, "POST", at, { minutes: 60 });
    const stored = () => one<Row>(`SELECT muted_until FROM telegraph_thread_member_mutes WHERE thread_id='${g}' AND user_id='${u}'`);
    const [late, first] = await during(WRITES_MUTE, mute, mute);
    is(first, 200); is(late, 200);
    assert.equal(Date.parse(late.body.mutedUntil), Date.parse(stored().muted_until));
    const [muted, lifted] = await during(WRITES_MUTE, mute, () => call(h, "DELETE", at));
    is(lifted, 200); is(muted, 200);
    assert.equal(Date.parse(muted.body.mutedUntil), Date.parse(stored().muted_until));
    assert.equal(is(await call(h, "POST", at, {}), 200).mutedUntil, "indefinite");
  });
  it("removing somebody again gives the first answer, and a stranger is still unknown", async () => {
    const [h, u, o] = [person(), person(), person()], g = group(h, u, o), remove = (who: string) => call(h, "POST", `/threads/${g}/moderation/${who}/remove`, {});
    const first = is(await remove(u), 200), again = is(await remove(u), 200);
    assert.equal(Date.parse(again.removedAt), Date.parse(first.removedAt));
    is(await remove(person()), 404);
    const [late, early] = await during(/UPDATE public\."message_thread_members"/, () => remove(o), () => remove(o));
    is(early, 200); is(late, 200);
    assert.equal(Date.parse(late.body.removedAt), Date.parse(early.body.removedAt));
  });
  // The id goes as a header, because a server from before it refuses a field that it does not know.
  const form = (a: string, s: string, { requestId, ...body }: Row) => call(a, "POST", `/threads/${s}/add-people`, body, requestId ? { "idempotency-key": requestId } : {});
  const made = (a: string) => count(`message_threads WHERE created_by='${a}' AND thread_type='group'`);
  it("a request id for a new group is accepted", async () => {
    const [a, b, c] = [person(), person(), person()];
    const s = direct(a, b);
    is(await form(a, s, { userIds: [c], title: "Pier", requestId: randomUUID() }), 201);
    is(await form(a, s, { userIds: [c], title: "Pier" }), 201);
    is(await form(a, s, { userIds: [c], requestId: "x" }), 400);
    assert.equal(made(a), 2);
  });
  if (!withMigration) return;
  it("the same new group asked for again is the first one, also after a block, and other people make a conflict", async () => {
    const [a, b, c, d] = [person(), person(), person(), person()], s = direct(a, b), requestId = randomUUID(), place = randomUUID();
    exec(`INSERT INTO places(id,name,normalized_name,status) VALUES('${place}','Pier','pier','active')`);
    const body = { userIds: [c], title: "Pier", requestId, carryForward: [{ kind: "PLACE", objectId: place }] }, first = is(await form(a, s, body), 201);
    const again = is(await form(a, s, body), 200);
    assert.deepEqual([again.threadId, again.memberUserIds.slice().sort(), again.carriedForward], [first.threadId, [a, b, c].sort(), first.carriedForward]);
    is(await form(a, s, { ...body, userIds: [c, d] }), 409);
    is(await form(a, s, { ...body, userIds: [d] }), 409);
    const bar = randomUUID();
    exec(`INSERT INTO places(id,name,normalized_name,status) VALUES('${bar}','Bar','bar','active')`);
    is(await form(a, s, { ...body, carryForward: [{ kind: "PLACE", objectId: bar }] }), 409);
    is(await form(a, s, { ...body, carryForward: [...body.carryForward, { kind: "PLACE", objectId: bar }] }), 409);
    is(await form(a, s, { ...body, carryForward: [] }), 409);
    is(await call(c, "POST", `/threads/${first.threadId}/leave`, {}), 200);
    is(await block(c, a), 200);
    assert.equal(is(await form(a, s, body), 200).threadId, first.threadId);
    assert.equal(made(a), 1);
    assert.deepEqual(host(first.threadId), [a]);
    assert.equal(count(`messages WHERE thread_id='${first.threadId}' AND msg_type='portava_object'`), 1);
    // The id belongs to the person: somebody else may use the same one.
    is(await form(b, direct(b, d), { userIds: [person()], requestId }), 201);
  });
  it("the same request id from the chat with somebody else is not the first group", async () => {
    const [a, b, c, d, e] = [person(), person(), person(), person(), person()], s = direct(a, b), body = { userIds: [c], requestId: randomUUID() }, first = is(await form(a, s, body), 201);
    is(await form(a, direct(a, d), body), 409);
    // Of a chat that is not theirs they learn nothing by it.
    is(await form(a, direct(d, e), body), 200);
    is(await call(b, "POST", `/threads/${s}/leave`, {}), 200);
    assert.equal(is(await form(a, s, body), 200).threadId, first.threadId);
    exec(`DELETE FROM profiles WHERE id='${b}'`);
    assert.equal(is(await form(a, s, body), 200).threadId, first.threadId);
    assert.equal(made(a), 1);
  });
  it("two of the same new group at once are one", async () => {
    const [a, b, c] = [person(), person(), person()], s = direct(a, b), body = { userIds: [c], title: "Pier", requestId: randomUUID() }, go = () => form(a, s, body);
    const [late, first] = await during(/telegraph_form_group/, go, go);
    is(first, 201); is(late, 200);
    assert.equal(late.body.threadId, first.body.threadId);
    assert.equal(made(a), 1);
    const other = { ...body, requestId: randomUUID() }, d = person();
    const [fewer, more] = await during(/telegraph_form_group/, () => form(a, s, other), () => form(a, s, { ...other, userIds: [c, d] }));
    is(more, 201); is(fewer, 409);
    assert.equal(made(a), 2);
  });
  it("what is carried into a new group counts for the burst limit", async () => {
    const [a, b, c] = [person(), person(), person()], s = direct(a, b), place = randomUUID();
    exec(`INSERT INTO places(id,name,normalized_name,status) VALUES('${place}','Pier','pier','active')`);
    const spend = async () => { for (const [tier, limit] of Object.entries(SEND_LIMITS)) for (let i = 0; i < limit; i += 1) checkRateLimit(sendLimiterId("ordinary", tier as keyof typeof SEND_LIMITS), a, limit, SEND_WINDOW_MS); };
    const [full] = await during(/"message_thread_members"/, () => form(a, s, { userIds: [c], requestId: randomUUID(), carryForward: [{ kind: "PLACE", objectId: place }] }), spend);
    assert.equal(full.status, 503, got(full));
    assert.equal(made(a), 0);
  });
  it("when the last host leaves, the member who is there longest becomes host and can open the group again", async () => {
    const [a, b, c] = [person(), person(), person()], g = group(a, b, c);
    is(await controls(a, g, { postingPolicy: "hosts_only" }), 200);
    is(await say(b, g, "hello?"), 403);
    is(await call(a, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), [b]);
    is(await say(b, g, "hello"), 201);
    is(await controls(b, g, { postingPolicy: "everyone" }), 200);
    is(await say(c, g, "hello"), 201);
  });
  it("a working account that is not muted comes first, and a group with another host changes nothing", async () => {
    const [a, muted, gone, b] = [person(), person(), person(), person()], g = group(a, muted, gone, b);
    exec(`INSERT INTO telegraph_thread_member_mutes(thread_id,user_id,muted_by) VALUES('${g}','${muted}','${a}'); UPDATE profiles SET account_status='deactivated' WHERE id='${gone}'`);
    is(await call(a, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), [b]);
    exec(`UPDATE message_thread_members SET role='admin' WHERE thread_id='${g}' AND user_id='${muted}'`);
    is(await call(b, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), [muted]);
    is(await call(muted, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), [gone]);
    is(await call(gone, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), []);
  });
  // As the administrators' routes store it. An unban sets the end to that moment and keeps the row.
  const restrict = (who: string, state: "suspended" | "banned", ends: string | null) =>
    exec(`INSERT INTO user_account_states(user_id,state,expires_at) VALUES('${who}','${state}',${ends === null ? "NULL" : `now()+interval '${ends}'`})`);
  it("a suspended or banned member does not become host while a working one is there, and one whose restriction is over does", async () => {
    for (const [state, ends] of [["suspended", "1 day"], ["suspended", null], ["banned", null], ["banned", "1 day"]] as const) {
      const [a, closed, b] = [person(), person(), person()], g = group(a, closed, b);
      restrict(closed, state, ends);
      is(await call(a, "POST", `/threads/${g}/leave`, {}), 200);
      assert.deepEqual(host(g), [b], `${state}, ends ${ends}`);
    }
    const [a, back, b] = [person(), person(), person()], g = group(a, back, b);
    restrict(back, "suspended", "-1 minute"); restrict(back, "banned", "-1 minute");
    is(await call(a, "POST", `/threads/${g}/leave`, {}), 200);
    assert.deepEqual(host(g), [back]);
  });
  it("a muted member comes before a suspended one, and of restricted members alone one whose suspension ends comes before a banned one", async () => {
    const [a, banned, soon, muted] = [person(), person(), person(), person()], g = group(a, banned, soon, muted);
    restrict(banned, "banned", null); restrict(soon, "suspended", "1 day"); mute(g, muted, a);
    const leaves = (who: string) => exec(`UPDATE message_thread_members SET left_at=now() WHERE thread_id='${g}' AND user_id='${who}'`);
    for (const [gone, next] of [[a, muted], [muted, soon], [soon, banned]] as const) { leaves(gone); assert.deepEqual(host(g), [next]); }
  });
  it("two hosts who leave at once, and a host whose membership is erased, leave a host behind", async () => {
    const [a, b, c, d] = [person(), person(), person(), person()], g = group(a, b, c, d);
    exec(`UPDATE message_thread_members SET role='admin' WHERE thread_id='${g}' AND user_id='${b}'`);
    const [one1, two] = [await pool.connect(), await pool.connect()], leave = (who: string) => `UPDATE message_thread_members SET left_at=now() WHERE thread_id='${g}' AND user_id='${who}'`;
    try {
      await one1.query("BEGIN"); await two.query("BEGIN");
      await one1.query(leave(a));
      const waiting = two.query(leave(b));
      for (let tries = 0; count("pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()") === 0; tries += 1) {
        assert.ok(tries < 200, "the second host did not wait for the first");
        await new Promise((ok) => setTimeout(ok, 5));
      }
      await one1.query("COMMIT"); await waiting; await two.query("COMMIT");
    } finally { one1.release(); two.release(); }
    assert.deepEqual(host(g), [c]);
    exec(`DELETE FROM message_thread_members WHERE thread_id='${g}' AND user_id='${c}'`);
    assert.deepEqual(host(g), [d]);
    exec(`DELETE FROM message_threads WHERE id='${g}'`);
    // A chat of two has no host.
    const t = direct(a, b);
    exec(`UPDATE message_thread_members SET role='admin' WHERE thread_id='${t}' AND user_id='${a}'`);
    is(await call(a, "POST", `/threads/${t}/leave`, {}), 200);
    assert.deepEqual(host(t), []);
  });
  const naming = (...groups: string[]) => groups.map((g) => `SELECT pg_advisory_xact_lock(hashtextextended('telegraph_group_host:${g}',0))`).join(";");
  it("two hosts whose accounts are erased at once do not stop each other", async () => {
    const [x, y, z] = [person(), person(), person()], one1 = group(x, y, z), two = group(y, x), erase = (who: string) => () => pool.query(`DELETE FROM profiles WHERE id='${who}'`);
    await linedUp(naming(one1, two), erase(x), erase(y));
    assert.equal(count(`profiles WHERE id IN ('${x}','${y}')`), 0);
    assert.deepEqual([host(one1), host(two)], [[z], []]);
  });
  it("two accounts that both host the same two groups are erased at once", async () => {
    const [x, y, z] = [person(), person(), person()], [g, h] = [randomUUID(), randomUUID()].sort() as [string, string];
    exec(`INSERT INTO message_threads(id,thread_type,created_by) VALUES('${g}','group','${x}'),('${h}','group','${y}')`);
    for (const [t, who, role] of [[g, x, "admin"], [h, x, "admin"], [h, y, "admin"], [g, y, "admin"], [g, z, "member"], [h, z, "member"]]) exec(`INSERT INTO message_thread_members(thread_id,user_id,role) VALUES('${t}','${who}','${role}')`);
    // In the order of the rows, which is the other way round for the second one.
    const erase = (who: string) => () => pool.query(`SET LOCAL enable_indexscan=off; SET LOCAL enable_indexonlyscan=off; SET LOCAL enable_bitmapscan=off; DELETE FROM message_thread_members WHERE user_id='${who}'`);
    await linedUp(naming(g, h), erase(x), erase(y));
    assert.deepEqual([host(g), host(h)], [[z], [z]]);
  });
  it("a host leaves while somebody else unsends a message, and both succeed", async () => {
    const [b, a] = [person(), person()].sort() as [string, string], c = person(), g = group(a, b, c), m = await sent(c, g, "oops");
    const [left, unsent] = await linedUp(naming(g), () => call(a, "POST", `/threads/${g}/leave`, {}), () => call(c, "POST", `/threads/${g}/messages/${m}/unsend`, {}));
    is(left!, 200); is(unsent!, 200);
    assert.equal(host(g).length, 1);
    assert.notEqual(host(g)[0], a);
  });
  for (const [how, go] of [["leaves", (a: string, g: string) => call(a, "POST", `/threads/${g}/leave`, {})], ["is erased", async (a: string) => { await pool.query(`DELETE FROM profiles WHERE id='${a}'`); return { status: 200, body: {} }; }]] as Array<[string, (a: string, g: string) => Promise<Answer>]>) {
    for (const others of [2, 5]) {
      it(`a host ${how} while somebody else in a group of ${others + 2} unsends a message, and both succeed`, async () => {
        // The unsend takes the rows in this order: it has all the others when it waits for the host.
        const people = Array.from({ length: others + 1 }, () => person()).sort(), a = people.pop()!, c = person(), g = group(a, ...people, c), m = await sent(c, g, "oops");
        exec(`UPDATE message_thread_members SET role=role WHERE thread_id='${g}' AND user_id='${a}'`);
        const [gone, unsent] = await linedUp(naming(g), () => go(a, g), () => call(c, "POST", `/threads/${g}/messages/${m}/unsend`, {}));
        is(gone!, 200); is(unsent!, 200);
        assert.equal(host(g).length, 1);
        assert.notEqual(host(g)[0], a);
      });
    }
  }
  for (const withMuted of [false, true]) it(`a host of several groups in which nobody ${withMuted ? "but a muted member " : ""}is free is erased, and none of the others fails`, async () => {
    const x = person(), muted = person(), all = Array.from({ length: 4 }, () => { const b = person(); return { g: withMuted ? group(x, muted, b) : group(x, b), b }; }), holders: pg.PoolClient[] = [];
    if (withMuted) for (const { g } of all) mute(g, muted, x);
    const take = (g: string, who: string) => `SELECT FROM message_thread_members WHERE thread_id='${g}' AND user_id='${who}' FOR UPDATE`;
    try {
      for (const { g, b } of all) { const c = await pool.connect(); holders.push(c); await c.query(`BEGIN; ${take(g, b)}`); }
      const erased = pool.query(`DELETE FROM message_thread_members WHERE user_id='${x}'`);
      erased.catch(() => {});
      await waiting(1);
      await Promise.all([erased, ...all.map(async ({ g }, i) => { await holders[i]!.query(take(g, x)); await holders[i]!.query("COMMIT"); })]);
    } finally { for (const c of holders) { await c.query("ROLLBACK"); c.release(); } }
    assert.equal(count(`message_thread_members WHERE user_id='${x}'`), 0);
    for (const { g } of all) assert.ok(!host(g).includes(muted), "the muted member became host");
  });
  it("the only one left becomes host, also when their row is taken for a moment", async () => {
    const [a, b] = [person(), person()], g = group(a, b), c = await pool.connect();
    try {
      await c.query(`BEGIN; UPDATE message_thread_members SET last_read_at=now() WHERE thread_id='${g}' AND user_id='${b}'`);
      const left = call(a, "POST", `/threads/${g}/leave`, {});
      await waiting(1);
      await c.query("COMMIT");
      is(await left, 200);
    } finally { await c.query("ROLLBACK"); c.release(); }
    assert.deepEqual(host(g), [b]);
  });
  const mute = (g: string, who: string, by: string) => exec(`INSERT INTO telegraph_thread_member_mutes(thread_id,user_id,muted_by) VALUES('${g}','${who}','${by}')`);
  const deactivate = (who: string) => exec(`UPDATE profiles SET account_status='deactivated' WHERE id='${who}'`);
  for (const [who, prepare] of [
    ["a muted member", (g, a, _b, c) => mute(g, c, a)],
    ["a member whose account is deactivated", (_g, _a, _b, c) => deactivate(c)],
    ["a member whose account is deactivated, where the other one is muted,", (g, a, b, c) => { mute(g, b, a); deactivate(c); }],
    ["a banned member", (_g, _a, _b, c) => restrict(c, "banned", null)],
  ] as Array<[string, (g: string, a: string, b: string, c: string) => void]>) {
    it(`${who} does not become host because the row of the next one is taken for a moment`, async () => {
      const [a, b, c] = [person(), person(), person()], g = group(a, c, b), reader = await pool.connect(); // c is there longer than b
      prepare(g, a, b, c);
      try {
        await reader.query(`BEGIN; UPDATE message_thread_members SET last_read_at=now() WHERE thread_id='${g}' AND user_id='${b}'`);
        const left = call(a, "POST", `/threads/${g}/leave`, {});
        await Promise.race([left, waiting(1)]);
        await reader.query("COMMIT");
        is(await left, 200);
      } finally { await reader.query("ROLLBACK"); reader.release(); }
      assert.deepEqual(host(g), [b]);
    });
  }
  for (const others of [1, 3]) {
    it(`a muted member in a group of ${others + 2} who unsends a message while the host leaves does not become host, and both succeed`, async () => {
      const people = Array.from({ length: others + 1 }, () => person()).sort(), a = people.pop()!, d = person(), g = group(a, ...people, d), m = await sent(d, g, "oops");
      mute(g, d, a);
      exec(`UPDATE message_thread_members SET role=role WHERE thread_id='${g}' AND user_id='${a}'`);
      const [left, unsent] = await linedUp(naming(g), () => call(a, "POST", `/threads/${g}/leave`, {}), () => call(d, "POST", `/threads/${g}/messages/${m}/unsend`, {}));
      is(left!, 200); is(unsent!, 200);
      assert.ok(!host(g).includes(d), "the muted member became host");
    });
  }
}

// ── Forwarding ───────────────────────────────────────────────────────────────

function forwarding(withMigration: boolean) {
  const forward = (who: string, t: string, sourceMessageId: string, requestId?: string) => call(who, "POST", `/threads/${t}/forward`, { sourceMessageId, ...(requestId ? { requestId } : {}) });
  const photo = async (who: string, t: string) => String(is(await call(who, "POST", `/threads/${t}/media`, { mediaUrl: `post-media/${who}/x.jpg`, mediaType: "image" }), 201).id);
  it("a message can be forwarded with and without a request id", async () => {
    const [a, b, c] = [person(), person(), person()], t = direct(a, c), m = await sent(a, direct(a, b), "Meet at the pier");
    is(await forward(a, t, m), 201); is(await forward(a, t, m), 201); is(await forward(a, t, m, randomUUID()), 201);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 3);
  });
  it("a photo that may never be shared in this chat is refused, without advice to try again", async () => {
    const [a, b, c] = [person(), person(), person()], s = group(b, a, c), m = await photo(b, s);
    exec(`INSERT INTO message_content_capabilities(message_id,capability,set_by) VALUES('${m}','ALLOW','${b}')`);
    const t = direct(a, c);
    const [late] = await during(/telegraph_prepare_media_forward/, () => forward(a, t, m, randomUUID()), async () => { exec(`UPDATE message_content_capabilities SET capability='NO_FORWARD' WHERE message_id='${m}'`); });
    assert.equal(late.status, 403, got(late));
    assert.doesNotMatch(late.body.message, /again|block/i);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 0);
  });
  if (!withMigration) return;
  it("the same forward again is the first one, also when the source or the copy is gone, and another source makes a conflict", async () => {
    const [a, b, c] = [person(), person(), person()], s = direct(a, b), t = direct(a, c), m = await sent(a, s, "Meet at the pier"), n = await sent(a, s, "At eight"), r = randomUUID();
    const first = is(await forward(a, t, m, r), 201), again = is(await forward(a, t, m, r), 200);
    assert.deepEqual([again.id, again.forwarded, again.contentCapability, again.createdAt], [first.id, first.forwarded, first.contentCapability, first.createdAt]);
    is(await forward(a, t, n, r), 409);
    is(await call(a, "POST", `/threads/${s}/messages/${m}/unsend`, {}), 200);
    assert.equal(is(await forward(a, t, m, r), 200).id, first.id);
    is(await call(a, "DELETE", `/messages/${first.id}`), 200);
    const gone = is(await forward(a, t, m, r), 200);
    assert.deepEqual([gone.id, gone.deleted], [first.id, true]);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 1);
    // The id of an ordinary message is not a forward.
    const key = randomUUID(); is(await say(a, t, "hello", key), 201); is(await forward(a, t, n, key), 409);
  });
  it("two of the same forward at once are one", async () => {
    const [a, b, c] = [person(), person(), person()], t = direct(a, c), m = await sent(a, direct(a, b), "Meet at the pier"), r = randomUUID(), go = () => forward(a, t, m, r);
    const [late, first] = await during(/telegraph_(forward_once|record_forward)/, go, go);
    is(first, 201); is(late, 200);
    assert.equal(late.body.id, first.body.id);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 1);
    const u = direct(a, person()), once = `SELECT telegraph_forward_once('${m}','${u}','${a}','Meet at the pier','text',NULL,'FORWARDED','SOURCE_POLICY',NULL,'${randomUUID()}')`;
    const [stored, waited] = await openTogether(once, once);
    assert.deepEqual([stored.outcome, waited.outcome, waited.messageId], ["forwarded", "replay", stored.messageId]);
  });
  it("a photo can be shared in a group with a block in it, and not in a chat of two", async () => {
    const [a, b, c, d] = [person(), person(), person(), person()], m = await photo(a, direct(a, b)), g = group(a, c, d), t = direct(a, d);
    is(await block(d, a), 200);
    is(await forward(a, g, m, randomUUID()), 201);
    is(await forward(a, t, m, randomUUID()), 403);
    assert.equal(scalar(`SELECT count(*) FROM messages WHERE thread_id='${t}'`), "0");
    // Also when the block comes after the server has looked.
    const u = direct(a, c), [late] = await during(/telegraph_prepare_media_forward/, () => forward(a, u, m, randomUUID()), () => block(c, a));
    assert.equal(late.status, 403, got(late));
    assert.equal(count(`messages WHERE thread_id='${u}'`), 0);
    // Whose photo it is still counts.
    assert.throws(() => { exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${b}','${c}'); SELECT telegraph_media_forward_facts('${m}','${g}','${c}')`); }, /forward_unavailable/);
  });
  it("a photo whose copy was deleted is not shared again by the same request", async () => {
    const [a, b, c] = [person(), person(), person()], t = direct(a, c), m = await photo(a, direct(a, b)), r = randomUUID();
    const first = is(await forward(a, t, m, r), 201), again = is(await forward(a, t, m, r), 200);
    assert.deepEqual([again.id, again.createdAt, again.deleted], [first.id, first.createdAt, undefined]);
    is(await call(a, "DELETE", `/messages/${first.id}`), 200);
    for (let round = 0; round < 2; round += 1) {
      const gone = is(await forward(a, t, m, r), 200);
      assert.deepEqual([gone.id, gone.deleted], [first.id, true]);
      exec("DELETE FROM telegraph_forward_media_jobs"); // as the daily clean-up does
    }
    assert.equal(count(`messages WHERE thread_id='${t}'`), 1);
  });
}

// ── Live cards and meetings ──────────────────────────────────────────────────

function cards() {
  let place = "";
  const card = (who: string, t: string, more: Row = {}) => call(who, "POST", `/telegraph/threads/${t}/live-references`, { subjectId: place, kind: "experience_state", note: "come here", ...more });
  before(() => {
    place = randomUUID();
    exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('4324_telegraph_live_reference_visibility.sql','eaa972396d43c4d756c8d03e7164d557c0356fd9513efee1d4e1320d37abb3ed','ci') ON CONFLICT DO NOTHING;
      INSERT INTO places(id,name,normalized_name,status) VALUES('${place}','Quiet Bar','quiet bar','active');
      INSERT INTO intel_live_promoted_scopes(scope_key,claim_type) VALUES('|crowd.level','crowd.level') ON CONFLICT DO NOTHING;
      INSERT INTO intel_state_snapshots(subject_id,zone_id,claim_type,value,confidence,confidence_band,source_count,privacy_eligible,distinct_actors,observed_at,expires_at) VALUES('${place}','','crowd.level','{"level":"busy"}',0.9,'strong',12,true,12,now(),now()+interval '1 hour')`);
  });
  it("whoever may not write a text may not share a live card", async () => {
    const [a, b] = [person(), person()], t = direct(a, b);
    is(await card(a, t), 201);
    is(await block(b, a), 200);
    const text = await say(a, t, "please"), refused = await card(a, t);
    assert.deepEqual([refused.status, refused.body.message], [403, text.body.message], got(refused));
    const [h, u, o] = [person(), person(), person()], g = group(h, u, o);
    is(await call(h, "POST", `/threads/${g}/moderation/${u}/mute`, { minutes: 60 }), 200);
    is(await card(u, g), 403);
    is(await card(o, g), 201);
    is(await call(h, "PUT", `/threads/${g}/controls`, { postingPolicy: "hosts_only" }), 200);
    is(await card(o, g), 403);
    is(await card(h, g), 201);
    is(await call(h, "PUT", `/threads/${g}/controls`, { postingPolicy: "everyone", linkPolicy: "hosts_only" }), 200);
    is(await card(o, g, { note: "see https://example.org/x" }), 403);
    const c = person(), secret = direct(c, person()), old = direct(c, person());
    exec(`UPDATE message_threads SET is_e2ee=true WHERE id='${secret}'; UPDATE message_threads SET status='archived' WHERE id='${old}'`);
    for (const chat of [secret, old]) { const r = await card(c, chat); assert.equal(r.status >= 400 && r.status < 500, true, got(r)); }
    assert.equal(count(`messages WHERE thread_id IN ('${secret}','${old}')`), 0);
    assert.equal(count(`messages WHERE thread_id IN ('${t}','${g}') AND subtype='live_reference'`), 3);
  });
  it("the same live card again is the first one", async () => {
    const [a, b] = [person(), person()], t = direct(a, b), clientId = randomUUID(), first = is(await card(a, t, { clientId }), 201), again = is(await card(a, t, { clientId }), 200);
    assert.deepEqual([again.messageId, again.reference], [first.messageId, first.reference]);
    is(await card(a, t, { clientId, note: "something else" }), 409);
    const other = { clientId: randomUUID() }, [late, early] = await during(INSERTS_MESSAGE, () => card(a, t, other), () => card(a, t, other));
    is(early, 201); is(late, 200);
    assert.equal(late.body.messageId, early.body.messageId);
    is(await card(a, t), 201); is(await card(a, t), 201);
    assert.equal(count(`messages WHERE thread_id='${t}'`), 4);
  });
}

function meetings(withMigration: boolean) {
  const post = (who: string, t: string, kind: string, payload: Row) => call(who, "POST", `/threads/${t}/coordination`, { kind, payload });
  const start = async (who: string, t: string) => String(is(await post(who, t, "COORDINATION_SESSION", { title: "Dinner", idempotencyKey: randomUUID() }), 201).session.sessionId);
  const step = (who: string, t: string, sessionId: string, to: string, more: Row = {}) => post(who, t, "COORDINATION_TRANSITION", { sessionId, to, ...more });
  it("the steps of a meeting follow each other", async () => {
    const [a, b] = [person(), person()], g = group(a, b, person()), s = await start(a, g), key = randomUUID();
    const first = is(await step(a, g, s, "ASSEMBLING", { expectedVersion: 0, idempotencyKey: key }), 201);
    assert.deepEqual([first.threadId, first.senderId, first.msgType, first.kind], [g, a, "coordination_transition", "COORDINATION_TRANSITION"]);
    assert.equal(is(await step(a, g, s, "ASSEMBLING", { idempotencyKey: key }), 200).version, 1);
    is(await step(b, g, s, "ACTIVE", { expectedVersion: 0 }), 409);
    is(await step(b, g, s, "ACTIVE", { expectedVersion: 1 }), 201);
    is(await step(b, g, s, "PREPARING"), 400);
    is(await step(b, g, randomUUID(), "ACTIVE"), 404);
  });
  if (!withMigration) return;
  const WRITES = /INSERT INTO public\."messages"|telegraph_add_coordination_step/;
  it("of two steps at once the later one is told what is true now", async () => {
    const [a, b] = [person(), person()], g = group(a, b, person()), s = await start(a, g);
    is(await step(a, g, s, "ASSEMBLING"), 201);
    const [late, first] = await during(WRITES, () => step(b, g, s, "ACTIVE", { expectedVersion: 1 }), () => step(a, g, s, "CANCELLED", { expectedVersion: 1 }));
    is(first, 201);
    assert.deepEqual([late.status, late.body.currentVersion, late.body.state], [409, 2, "CANCELLED"], got(late));
    assert.equal(count(`messages WHERE thread_id='${g}' AND msg_type='coordination_transition'`), 2);
    // Without a version the step is only stored when it is still possible.
    const x = await start(a, g);
    const [never] = await during(WRITES, () => step(b, g, x, "ASSEMBLING"), () => step(a, g, x, "CANCELLED"));
    assert.equal(never.status, 400, got(never));
    // Another meeting of the same chat does not stand in the way.
    const [y, z] = [await start(a, g), await start(a, g)], [mine, other] = await during(WRITES, () => step(b, g, y, "ASSEMBLING", { expectedVersion: 0 }), () => step(a, g, z, "ASSEMBLING"));
    is(mine, 201); is(other, 201);
    const times = rows<Row>(`SELECT created_at FROM messages WHERE thread_id='${g}' AND msg_type='coordination_transition' ORDER BY sequence`).map((r) => Date.parse(r.created_at));
    assert.deepEqual(times, [...new Set(times)].sort((p, q) => p - q));
  });
  it("the same step twice at once is one step", async () => {
    const [a, b] = [person(), person()], g = group(a, b, person()), s = await start(a, g), more = { idempotencyKey: randomUUID() };
    const [late, first] = await during(WRITES, () => step(a, g, s, "ASSEMBLING", more), () => step(a, g, s, "ASSEMBLING", more));
    is(first, 201);
    assert.equal(is(late, 200).duplicate, true);
    assert.equal(count(`messages WHERE thread_id='${g}' AND msg_type='coordination_transition'`), 1);
  });
  it("two steps that are being stored together count one after the other", async () => {
    const [a, b] = [person(), person()], g = group(a, b), s = await start(a, g);
    const store = (who: string) => `SELECT telegraph_add_coordination_step('${g}','${s}','${who}','{}','ACTIVE',0)`, [first, late] = await openTogether(store(a), store(b));
    assert.deepEqual([first.outcome, late.outcome], ["added", "changed"]);
  });
  it("a meeting that is taken back at the same moment takes no step, and neither request fails", async () => {
    const [a, b] = [person(), person()], g = group(a, b), [s, x] = [await start(a, g), await start(a, g)];
    const [gone] = await during(WRITES, () => step(b, g, s, "ASSEMBLING"), () => call(a, "DELETE", `/messages/${s}`));
    is(gone, 404);
    const [unsent, late] = await linedUp(`SELECT FROM message_threads WHERE id='${g}' FOR UPDATE`, () => call(a, "POST", `/threads/${g}/messages/${x}/unsend`, {}), () => step(b, g, x, "ASSEMBLING"));
    is(unsent!, 200); is(late!, 404);
    assert.equal(count(`messages WHERE thread_id='${g}' AND msg_type='coordination_transition'`), 0);
  });
}

for (const withMigration of [false, true]) {
  describe(`chats, ${withMigration ? "with" : "without"} 4476`, { skip, concurrency: false }, () => {
    const copy = `telegraph_decisions_${withMigration ? "on" : "off"}_${process.pid}`;
    before(() => open(copy, withMigration));
    after(() => close(copy));
    beforeEach(async () => { await settled(); meeting = null; });
    describe("sending", sending);
    describe("reading", reading);
    describe("editing, deleting and unsending", changing);
    describe("message requests", requests);
    describe("groups", () => groups(withMigration));
    describe("forwarding", () => forwarding(withMigration));
    describe("live cards", cards);
    describe("meetings", () => meetings(withMigration));
  });
}

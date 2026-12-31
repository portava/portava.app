/**
 * The newer choice stands, and the same tap again gets the same answer: Passport shares, push addresses, who may see a
 * profile, cover photos, claims, account notices, stamps and their pictures, featured posts, memories and tags. Over HTTP
 * through the real routes and PostgreSQL, on two structures:
 *
 *   without 4484   a copy of the database this suite is given, with it taken out where it is installed
 *   with 4484      every check, also those that only the database can hold
 *
 * `during` lets a second request finish when the first one is about to send the named statement, after everything it has
 * read. `whileOpen` calls one function while another is still open in its own session. `unheard` stores a statement and
 * loses the answer. `inTurn` lets several sessions go on in an order that is given. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions, the picture worker with its placeholder
 * pictures. PostgREST is postgrestSqlBridge; the file store is a list in memory. Synthetic people; the copies are dropped.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import sharp from "sharp";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { runGenerationCycle } from "../../lib/stamps/generationWorker.js";
import { _setTestStampImageProvider, type StampImageProvider } from "../../lib/stamps/imageProvider.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const APPLY = file("../../migrations/4484_newer_choice_stands.sql"), UNDO = file("../../../../../db/rollback/2026-12-28-4484-newer-choice-stands-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.copy_profile_visibility(uuid)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "", admin2 = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refused: RegExp | null = null, lost: RegExp | null = null;
const signedIn: Record<string, string> = {}, files = new Set<string>();
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    if (refused && statements.some((s) => refused!.test(s))) throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      if (lost && statements.some((s) => lost!.test(s))) { lost = null; throw Object.assign(new Error("connection lost before the answer"), { code: "08006" }); }
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy -= 1; }
  },
};

/** Lets `second` happen when `first` is about to send the statement `at`. Returns what each of them got. */
async function during<A, T>(at: RegExp, first: () => Promise<A>, second: () => Promise<T>): Promise<[A, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** The database refuses every statement `at` while `what` runs. */
async function refusing<T>(at: RegExp, what: () => Promise<T>): Promise<T> {
  refused = at;
  try { return await what(); } finally { refused = null; }
}
/** The database stores the first statement `at` of `what`, and the answer to it is lost. */
async function unheard<T>(at: RegExp, what: () => Promise<T>): Promise<T> {
  lost = at;
  try { return await what(); } finally { assert.equal(lost, null, `never sent ${at}`); lost = null; }
}
/** Is this session waiting for a lock that another one holds? */
const waits = async (pid: number) => (await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'", [pid])).rows.length > 0;
/** `second` is called while `first` is not committed yet: it has to wait for it, and answers after it. */
async function whileOpen(first: string, second: string, between = () => {}): Promise<[any, any]> {
  const a = await pool.connect(), b = await pool.connect(), answer = (r: pg.QueryResult) => Object.values(r.rows[0] ?? {})[0];
  try {
    const pid = (await b.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await a.query("BEGIN");
    const mine = answer(await a.query(first));
    between();
    let over = false, waited = false;
    const theirs = b.query(second).then((r) => answer(r), (e) => `${e.code} ${e.message}`).finally(() => { over = true; });
    while (!over && !(waited = await waits(pid))) await new Promise((ok) => setTimeout(ok, 1));
    await a.query("COMMIT");
    const other = await theirs;
    assert.equal(waited, true, `the second one did not wait for the first: ${JSON.stringify(other)}`);
    return [mine, other];
  } finally { await a.query("ROLLBACK").catch(() => {}); a.release(); b.release(); }
}
/**
 * Runs `calls` at the same time, each in a session of its own. Before they start, one more session per statement of `holds`
 * has run that statement and is still open. The calls begin one after the other, each when the one before it waits; then the
 * holding sessions end in turn, each when every call is over or waits for somebody who is still there. Returns the answers.
 */
async function inTurn(holds: string[], calls: string[]): Promise<any[]> {
  const holders = await Promise.all(holds.map(() => pool.connect())), callers = await Promise.all(calls.map(() => pool.connect()));
  const pidOf = async (c: pg.PoolClient): Promise<number> => (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  try {
    const held = await Promise.all(holders.map(pidOf)), pids = await Promise.all(callers.map(pidOf)), over = calls.map(() => false), ended: number[] = [];
    for (const [i, h] of holders.entries()) { await h.query("BEGIN"); await h.query(holds[i]!); }
    /** The call is over, or waits, and not for a session that has just ended. */
    const still = async (i: number): Promise<boolean> => {
      if (over[i]) return true;
      const by: number[] = (await pool.query("SELECT pg_blocking_pids($1) AS by", [pids[i]])).rows[0].by;
      return by.length > 0 && !by.some((pid) => ended.includes(pid));
    };
    const rest = async (n: number) => { for (let i = 0; i < n;) { if (await still(i)) i += 1; else { i = 0; await new Promise((ok) => setTimeout(ok, 1)); } } };
    const answers: Promise<any>[] = [];
    for (const [i, c] of callers.entries()) {
      answers.push(c.query(calls[i]!).then((r) => Object.values(r.rows[0] ?? {})[0] ?? null, (e) => `${e.code} ${e.message}`).finally(() => { over[i] = true; }));
      await rest(i + 1);
    }
    for (const [i, h] of holders.entries()) { await h.query("COMMIT"); ended.push(held[i]!); await rest(calls.length); }
    return await Promise.all(answers);
  } finally {
    for (const h of holders) { await h.query("ROLLBACK").catch(() => {}); h.release(); }
    for (const c of callers) c.release();
  }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}
const setFlag = (flag: string, on: boolean) => {
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`);
  invalidateFlagsCache();
};

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? APPLY : UNDO);
  for (const flag of ["passport_event_share_enabled", "passport_memories_enabled", "intel_capture_quick_signal", "stamp_admire_enabled", "stamp_showcase_enabled",
    "stamp_auto_approve_artwork", "tag_permission_approval_required_enabled"]) setFlag(flag, true);
  for (const flag of ["stamp_premium_rendering_enabled", "disable_media_uploads"]) setFlag(flag, false);
  // Pictures that waited before this suite would come first.
  exec("UPDATE stamp_generation_queue SET status='archived' WHERE status IN ('queued','generating')");
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://newer-choice.invalid", tokens: () => signedIn });
  const bucket = () => ({
    upload: async (path: string, _body: unknown, opts?: { upsert?: boolean }) => {
      if (files.has(path) && !opts?.upsert) return { data: null, error: { message: "The resource already exists" } };
      files.add(path);
      return { data: { path }, error: null };
    },
    remove: async (paths: string[]) => { for (const p of paths) files.delete(p); return { data: [], error: null }; },
    list: async () => ({ data: [], error: null }),
    getPublicUrl: (path: string) => ({ data: { publicUrl: `https://files.invalid/${path}` } }),
    createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://files.invalid/${path}` }, error: null }),
  });
  Object.defineProperty(bridge.client, "storage", { configurable: true, value: {
    from: bucket, getBucket: async () => ({ data: { id: "profile-media" }, error: null }), listBuckets: async () => ({ data: [{ id: "profile-media", name: "profile-media" }], error: null }),
    createBucket: async () => ({ data: null, error: null }), updateBucket: async () => ({ data: null, error: null }),
  } });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use((req, res, next) => (String(req.headers["content-type"]).startsWith("image/") ? next() : express.json()(req, res, next)));
  for (const name of ["passport", "passportStamps", "events", "notifications", "profile", "intel", "stampAdmire", "stampShowcase", "adminFeatured", "adminStamps", "stampCatalog", "tags"]) {
    app.use("/api", (await import(`../../routes/${name}.js`)).default);
  }
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  [admin, admin2] = [person("choiceadmin"), person("choiceadmin")];
  exec(`UPDATE profiles SET role='admin' WHERE id IN ('${admin}','${admin2}')`);
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  _setTestFetch(null);
  _setTestStampImageProvider(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const raw = Buffer.isBuffer(body);
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: raw ? new Uint8Array(body as Buffer) : JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const answered = (a: Answer, status: number) => assert.equal(a.status, status, got(a));
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));

// ── Event Passport shares ────────────────────────────────────────────────────

function eventShares(withMigration: boolean) {
  function gathering() {
    const host = person("choicehost"), owner = person("choiceowner"), guest = person("choiceguest"), event = randomUUID();
    exec(`INSERT INTO events(id,title,host_id,state,starts_at,ends_at) VALUES('${event}','Rooftop','${host}','open',now()+interval '1 hour',now()+interval '3 hours');
      INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${event}','${owner}','going'),('${event}','${guest}','going')`);
    return { owner, guest, event, live: () => rows<{ token: string }>(`SELECT token FROM event_passport_shares WHERE event_id='${event}' AND user_id='${owner}' AND revoked_at IS NULL`).map((r) => r.token),
      share: () => call(owner, "POST", "/passport/event-share", { eventId: event }), stop: () => call(owner, "POST", `/passport/event-share/${event}/revoke`),
      mine: () => call(owner, "GET", `/passport/event-share/${event}`), scan: (token: string) => call(guest, "GET", `/passport/event-passport/${token}`) };
  }
  const STORES = /INSERT INTO public\."event_passport_shares"|public\."create_event_passport_share"/;

  it("a share opens for nobody while its owner is not at the event", async () => {
    const { owner, event, share, scan, mine } = gathering();
    const made = await share(); answered(made, 201);
    const token = made.body.share.token;
    answered(await scan(token), 200);
    assert.equal((await mine()).body.share.token, token);
    exec(`DELETE FROM event_rsvps WHERE event_id='${event}' AND user_id='${owner}'`);
    answered(await scan(token), 403);
    assert.equal((await mine()).body.share, null);
    assert.equal((await refusing(/FROM public\."event_rsvps"/, () => scan(token))).status, 500, "attendance that cannot be read is no reason to call the share withdrawn, nor to open it");
  });

  it("two shares made at once are one share, and a new one later replaces it", async () => {
    const { share, live, scan } = gathering();
    for (const round of [1, 2]) {
      const [late, first] = await during(STORES, share, share);
      answered(first, 201); answered(late, 201);
      assert.equal(late.body.share.token, first.body.share.token, `round ${round}`);
      assert.deepEqual(live(), [first.body.share.token]);
    }
    const before = live()[0]!, next = await share();
    assert.notEqual(next.body.share.token, before);
    assert.deepEqual(live(), [next.body.share.token]);
    answered(await scan(before), 403);
  });

  if (withMigration) it("'stop sharing' is not overtaken by a share that is still being made", async () => {
    for (const earlier of ["none", "live", "stopped"]) {
      const { share, stop, live, event } = gathering();
      if (earlier !== "none") answered(await share(), 201);
      if (earlier === "stopped") answered(await stop(), 200);
      const [late, stopped] = await during(STORES, share, stop);
      answered(stopped, 200);
      assert.equal(stopped.body.revoked, earlier === "live", `${earlier}: ${got(stopped)}`);
      assert.deepEqual(live(), [], `${earlier}: nothing is shared after the newer stop`);
      answered(late, 409);
      assert.match(late.body.message, /You stopped sharing/);
      answered(await stop(), 200);
      assert.equal(count(`event_passport_shares WHERE event_id='${event}'`), 1, `${earlier}: repeated stops add nothing`);
      answered(await share(), 201);
      assert.equal(live().length, 1, `${earlier}: sharing again works`);
    }
  });

  if (withMigration) it("two functions about the same share run one after the other", async () => {
    const make = (g: ReturnType<typeof gathering>, token: string) => `SELECT create_event_passport_share('${g.owner}','${g.event}','${token.repeat(40)}',now()+interval '1 hour',NULL,NULL)`;
    const stop = (g: ReturnType<typeof gathering>) => `SELECT stop_event_passport_share('${g.owner}','${g.event}')`;
    const twice = gathering(), [made, met] = await whileOpen(make(twice, "a"), make(twice, "b"));
    assert.deepEqual([made.outcome, met.outcome, met.share?.token], ["created", "live", "a".repeat(40)], JSON.stringify(met));
    assert.deepEqual(twice.live(), ["a".repeat(40)]);
    const stopped = gathering(), [, late] = await whileOpen(stop(stopped), make(stopped, "c"));
    assert.equal(late.outcome, "stopped");
    assert.deepEqual(stopped.live(), []);
    const ended = gathering();
    assert.deepEqual((await whileOpen(make(ended, "d"), stop(ended)))[1], true);
    assert.deepEqual(ended.live(), []);
  });
}

// ── The push address of a phone, and account notices ─────────────────────────

function devices(withMigration: boolean) {
  it("a late registration does not give the phone back to the account that left it", async (t) => {
    // Both requests and all retries see exactly the same wall time.
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const settles = /DELETE FROM public\."notification_devices"|public\."settle_push_token"/, stores = /INSERT INTO public\."notification_devices"/;
    for (const [at, buddy] of [[settles, false], [settles, true], [stores, false], [stores, true]] as const) {
      const [earlier, now] = [person("choicephone"), person("choicephone")], pushToken = `ExponentPushToken[${randomUUID()}]`;
      if (buddy) for (const id of [earlier, now]) exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${id}','Lisbon')`);
      const register = (who: string) => () => call(who, "POST", "/me/devices", { pushToken, platform: "expo" });
      const [late, first] = await during(at, register(earlier), register(now));
      answered(first, 201); answered(late, 409);
      assert.deepEqual(rows(`SELECT user_id FROM notification_devices WHERE push_token='${pushToken}'`), [{ user_id: now }]);
      assert.deepEqual(rows(`SELECT id FROM profiles WHERE expo_push_token='${pushToken}'`), [{ id: now }]);
      if (buddy) assert.deepEqual(rows(`SELECT user_id FROM rent_buddy_profiles WHERE expo_push_token='${pushToken}'`), [{ user_id: now }]);
      // Whoever really signs in later has the phone.
      answered(await register(earlier)(), 201);
      assert.deepEqual(rows(`SELECT user_id FROM notification_devices WHERE push_token='${pushToken}'`), [{ user_id: earlier }]);
      assert.deepEqual(rows(`SELECT id FROM profiles WHERE expo_push_token='${pushToken}'`), [{ id: earlier }]);
      const [again, twice] = await during(at, register(earlier), register(earlier));
      answered(again, 201); answered(twice, 201);
      assert.equal(count(`notification_devices WHERE push_token='${pushToken}'`), 1);
    }
  });

  it("a tied registration from a different worker cannot evict the account already holding the phone", async (t) => {
    const instant = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now: instant });
    const owner = person("choicephone"), other = person("choicephone");
    const pushToken = 'ExponentPushToken[' + randomUUID() + ']';
    const register = () => call(other, "POST", "/me/devices", { pushToken, platform: "expo" });
    exec("INSERT INTO notification_devices(user_id,push_token,last_used_at) VALUES(" +
      [owner, pushToken, new Date(instant).toISOString()].map(lit).join(",") + ")");
    exec("UPDATE profiles SET expo_push_token=" + lit(pushToken) + " WHERE id=" + lit(owner));
    exec("INSERT INTO rent_buddy_profiles(user_id,city,expo_push_token) VALUES(" + lit(owner) + ",'Lisbon'," + lit(pushToken) + ")");
    const holders = () => [
      rows("SELECT user_id FROM notification_devices WHERE push_token=" + lit(pushToken)),
      rows("SELECT id AS user_id FROM profiles WHERE expo_push_token=" + lit(pushToken)),
      rows("SELECT user_id FROM rent_buddy_profiles WHERE expo_push_token=" + lit(pushToken)),
    ];
    answered(await register(), 409);
    assert.deepEqual(holders(), Array(3).fill([{ user_id: owner }]));
    t.mock.timers.tick(10);
    answered(await register(), 201);
    assert.deepEqual(holders(), [[{ user_id: other }], [{ user_id: other }], []]);
  });

  it("an unreadable timestamp check cannot claim another account's phone", async () => {
    const who = person("choicephone"), pushToken = 'ExponentPushToken[' + randomUUID() + ']';
    const register = () => call(who, "POST", "/me/devices", { pushToken, platform: "expo" });
    answered(await refusing(/SELECT .*FROM public\."notification_devices"/s, register), 503);
    assert.equal(count("notification_devices WHERE push_token=" + lit(pushToken)), 0);
    assert.equal(count("profiles WHERE expo_push_token=" + lit(pushToken)), 0);
  });

  it("a registration that comes too late gives up every older copy of the address", async () => {
    const [earlier, now] = [person("choicephone"), person("choicephone")], pushToken = `ExponentPushToken[${randomUUID()}]`;
    const holds = () => [`notification_devices WHERE user_id='${earlier}' AND push_token='${pushToken}'`, `profiles WHERE id='${earlier}' AND expo_push_token='${pushToken}'`,
      `rent_buddy_profiles WHERE user_id='${earlier}' AND expo_push_token='${pushToken}'`].map(count);
    exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${earlier}','Lisbon')`);
    const register = () => call(earlier, "POST", "/me/devices", { pushToken, platform: "expo" });
    answered(await register(), 201);
    assert.deepEqual(holds(), [1, 1, 1]);
    // The other account has stored its later registration, and its request went no further.
    exec(`INSERT INTO notification_devices(user_id,push_token,last_used_at) VALUES('${now}','${pushToken}',now()+interval '1 minute')`);
    answered(await register(), 409);
    assert.deepEqual(holds(), [0, 0, 0]);
    assert.equal(count(`notification_devices WHERE push_token='${pushToken}' AND user_id='${now}'`), 1);
  });

  if (withMigration) it("two registrations of one phone are settled one after the other", async () => {
    const [earlier, now] = [person("choicephone"), person("choicephone")], pushToken = `ExponentPushToken[${randomUUID()}]`;
    const store = (who: string, second: number) => exec(`INSERT INTO notification_devices(user_id,push_token,last_used_at) VALUES('${who}','${pushToken}','2026-01-01 00:00:0${second}+00')`);
    const settle = (who: string, second: number) => `SELECT settle_push_token('${who}','${pushToken}','2026-01-01 00:00:0${second}+00',true)`;
    store(earlier, 1);
    assert.deepEqual(await whileOpen(settle(earlier, 1), settle(now, 2), () => store(now, 2)), ["claimed", "claimed"]);
    assert.deepEqual(rows(`SELECT user_id FROM notification_devices WHERE push_token='${pushToken}'`), [{ user_id: now }]);
    assert.deepEqual(rows(`SELECT id FROM profiles WHERE expo_push_token='${pushToken}'`), [{ id: now }]);
  });

  if (withMigration) it("two phones that change hands between two accounts at the same moment are both settled", async () => {
    for (const where of ["profiles", "rent_buddy_profiles"]) for (const turned of [false, true]) {
      const pair = [person("choicephone"), person("choicephone")].sort(), [one, other] = (turned ? pair.reverse() : pair) as [string, string];
      const [first, second] = [`ExponentPushToken[${randomUUID()}]`, `ExponentPushToken[${randomUUID()}]`], key = where === "profiles" ? "id" : "user_id";
      if (where !== "profiles") for (const id of pair) exec(`INSERT INTO rent_buddy_profiles(user_id,city) VALUES('${id}','Lisbon')`);
      // `other` has the first phone and `one` the second; now each of them registers the phone of the other one.
      exec(`UPDATE ${where} SET expo_push_token='${first}' WHERE ${key}='${other}'; UPDATE ${where} SET expo_push_token='${second}' WHERE ${key}='${one}';
        INSERT INTO notification_devices(user_id,push_token,last_used_at) VALUES('${one}','${first}','2026-01-01 00:00:02+00'),('${other}','${second}','2026-01-01 00:00:02+00')`);
      const settle = (who: string, token: string) => `SELECT settle_push_token('${who}','${token}','2026-01-01 00:00:02+00',true)`;
      const hold = (id: string) => `SELECT 1 FROM ${where} WHERE ${key}='${id}' FOR UPDATE`;
      assert.deepEqual(await inTurn([hold(other), hold(one)], [settle(one, first), settle(other, second)]), ["claimed", "claimed"], `${where} ${turned}`);
      assert.deepEqual(rows(`SELECT expo_push_token AS phone FROM ${where} WHERE ${key} IN ('${one}','${other}') ORDER BY ${key}='${other}'`), [{ phone: first }, { phone: second }]);
    }
  });

  it("every different account notice is delivered, and the same one sent twice is one", async () => {
    const reader = person("choicereader"), stored = () => count(`notifications WHERE user_id='${reader}' AND event_type='admin.account_notice'`);
    const notice = (subject: string, body: string, who = admin) => call(who, "POST", "/admin/notifications/account-notice", { userId: reader, subject, body });
    const first = await notice("Your report", "It was closed."); answered(first, 201);
    answered(await notice("Your account", "It will be closed on Friday."), 201);
    assert.equal(stored(), 2);
    const again = await notice("Your report", "It was closed.");
    answered(again, 200);
    assert.equal(again.body.ok, true, got(again));
    assert.equal(again.body.notification.id, first.body.notification.id);
    const other = person("choicereader");
    answered(await call(admin, "POST", "/admin/notifications/account-notice", { userId: other, subject: "Your report", body: "It was closed." }), 201);
    await settled();
    assert.equal(stored(), 2);
  });
}

// ── Who may see a profile, and its cover photo ───────────────────────────────

function profiles(withMigration: boolean) {
  const copies = (id: string) => one(`SELECT p.is_private,s.profile_visibility AS chosen,u.profile_visibility AS older FROM profiles p
    LEFT JOIN profile_privacy_settings s ON s.user_id=p.id LEFT JOIN user_privacy_settings u ON u.user_id=p.id WHERE p.id='${id}'`);
  it("the choice that is stored last applies everywhere", async () => {
    const see = (who: string, profile_visibility: string) => () => call(who, "PATCH", "/me/privacy", { profile_visibility });
    for (const at of [/UPDATE public\."profiles"|public\."copy_profile_visibility"/, /INSERT INTO public\."user_privacy_settings"|public\."copy_profile_visibility"/]) {
      const who = person("choiceprivate");
      const [late, newer] = await during(at, see(who, "public"), see(who, "private"));
      answered(newer, 200); answered(late, 200);
      await settled();
      assert.deepEqual(copies(who), { is_private: true, chosen: "private", older: "private" });
      assert.equal(newer.body.profile_visibility, "private");
      assert.equal(late.body.profile_visibility, "private", "the late answer says what is true now");
    }
    const who = person("choiceprivate");
    for (const [visibility, is_private, older] of [["private", true, "private"], ["followers_only", false, null], ["public", false, "public"]] as const) {
      answered(await see(who, visibility)(), 200);
      await settled();
      assert.deepEqual(copies(who), { is_private, chosen: visibility, older });
    }
    answered(await call(who, "PATCH", "/me/privacy", { show_posts: false }), 200);
    assert.deepEqual(copies(who), { is_private: false, chosen: "public", older: "public" }, "another setting copies nothing");
  });

  if (withMigration) it("the setting is read when nobody else holds the profile, and stops no deactivation or deletion", async () => {
    for (const other of ["set_account_self_deactivation", "request_recoverable_account_deletion"]) {
      const who = person("choiceprivate");
      answered(await call(who, "PATCH", "/me/privacy", { profile_visibility: "public" }), 200);
      const x = await pool.connect(), y = await pool.connect();
      try {
        const pid = (await y.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        await x.query("BEGIN; SELECT 1 FROM profiles WHERE id='" + who + "' FOR UPDATE"); // the first row that both of them take
        const copied = y.query("SELECT copy_profile_visibility($1) AS now", [who]).then((r) => r.rows[0].now, (e) => `${e.code} ${e.message}`);
        while (!(await waits(pid))) await new Promise((ok) => setTimeout(ok, 1));
        exec(`SET lock_timeout='2s'; UPDATE profile_privacy_settings SET profile_visibility='private' WHERE user_id='${who}'`);
        const left = await x.query(`SELECT ${other}($1) AS answer`, [who]).then((r) => r.rows[0].answer, (e) => `${e.code} ${e.message}`);
        assert.equal(left.ok, true, `${other}: ${JSON.stringify(left)}`);
        await x.query("COMMIT");
        assert.equal(await copied, "private", "the setting of a moment ago is not copied over the newer one");
      } finally { await x.query("ROLLBACK").catch(() => {}); x.release(); y.release(); }
      assert.equal(copies(who).is_private, true);
    }
  });

  if (withMigration) it("copying the setting and the first row of the older table do not stop each other", async () => {
    const who = person("choiceprivate");
    exec(`INSERT INTO profile_privacy_settings(user_id,profile_visibility) VALUES('${who}','private') ON CONFLICT (user_id) DO UPDATE SET profile_visibility='private'; DELETE FROM user_privacy_settings WHERE user_id='${who}'`);
    // The earlier server stores that row itself. It names the profile, so storing it holds the profile for a moment.
    assert.deepEqual(await inTurn([`SELECT 1 FROM profiles WHERE id='${who}' FOR UPDATE`],
      [`SELECT copy_profile_visibility('${who}')`, `INSERT INTO user_privacy_settings(user_id,profile_visibility) VALUES('${who}','private') ON CONFLICT (user_id) DO UPDATE SET profile_visibility='private' RETURNING 'stored'`]), ["private", "stored"]);
    assert.deepEqual(copies(who), { is_private: true, chosen: "private", older: "private" });
  });

  it("a visibility that cannot be applied everywhere is not called saved", async () => {
    const who = person("choiceprivate");
    const answer = await refusing(/UPDATE public\."profiles"|public\."copy_profile_visibility"/, () => call(who, "PATCH", "/me/privacy", { profile_visibility: "private" }));
    answered(answer, 500);
    answered(await call(who, "PATCH", "/me/privacy", { profile_visibility: "private" }), 200);
    assert.equal(copies(who).is_private, true);
  });

  it("a cover change that is refused leaves the earlier cover", async () => {
    const who = person("choicecover"), picture = await sharp({ create: { width: 60, height: 30, channels: 3, background: "#456" } }).jpeg().toBuffer();
    const upload = () => call(who, "POST", "/me/cover/upload", picture, { "content-type": "image/jpeg" });
    const stored = () => scalar(`SELECT cover_photo_url FROM profiles WHERE id='${who}'`)!.replace(/^profile-media\//, "");
    const first = await upload(); answered(first, 201);
    answered(await call(who, "PATCH", "/me/profile", { coverUrl: first.body.url }), 200);
    const second = await upload(); answered(second, 201);
    assert.notEqual(second.body.path, first.body.path, "a new picture is a new file");
    assert.equal((await refusing(/UPDATE public\."profiles"/, () => call(who, "PATCH", "/me/profile", { coverUrl: second.body.url }))).status, 500);
    answered(await call(who, "DELETE", "/me/cover/file", { path: second.body.path }), 204);
    assert.equal(files.has(second.body.path), false);
    assert.equal(stored(), first.body.path);
    assert.equal(files.has(first.body.path), true, "the cover that the profile names is still there");
    answered(await call(who, "DELETE", "/me/cover/file", { path: first.body.path }), 409);
    assert.equal(files.has(first.body.path), true, "a file that the profile uses is not removed");
    const third = await upload();
    answered(await call(who, "PATCH", "/me/profile", { coverUrl: third.body.url }), 200);
    await settled();
    assert.equal(stored(), third.body.path);
    assert.equal(files.has(first.body.path), false, "the replaced cover is cleared away");

    const avatar = await call(who, "POST", "/me/avatar/upload", picture, { "content-type": "image/jpeg" }); answered(avatar, 201);
    answered(await call(who, "PATCH", "/me/profile", { avatarUrl: avatar.body.url }), 200);
    answered(await call(who, "DELETE", "/me/avatar/file", { path: avatar.body.path }), 409);
    assert.equal(files.has(avatar.body.path), true);
    const unread = await upload();
    assert.equal((await refusing(/SELECT .*FROM public\."profiles"/s, () => call(who, "DELETE", "/me/cover/file", { path: unread.body.path }))).status >= 400, true);
    assert.equal(files.has(unread.body.path), true, "nothing is removed while the profile cannot be read");
  });
}

// ── Claims about a place ─────────────────────────────────────────────────────

function claims(withMigration: boolean) {
  function claim(over: Row = {}) {
    const id = randomUUID(), place: string = over.place ?? randomUUID();
    if (!over.place) exec(`INSERT INTO places(id,name,normalized_name) VALUES('${place}','Stop','stop')`);
    exec(`INSERT INTO intel_claims(id,subject_kind,subject_id,claim_type,value,status,observed_at,expires_at,promotion_source) VALUES('${id}','experience','${place}','crowd.level','{"level":"busy"}',
      '${over.status ?? "active"}',now()-interval '2 minutes',${over.expires ?? "now()+interval '40 minutes'"},${over.by ? `'${over.by}'` : "NULL"})`);
    return { id, place };
  }
  const traveller = () => { const id = person("choicetraveller"); exec(`INSERT INTO intel_contribution_consent(user_id,enabled,consent_version,consented_at) VALUES('${id}',true,'intel_contributions_v1',now()-interval '1 day')`); return id; };
  const say = (who: string, id: string, stance: string) => call(who, "POST", `/v1/intel/claims/${id}/confirm`, { stance, observedAt: new Date().toISOString() });
  const said = (id: string) => rows(`SELECT stance FROM intel_confirmations WHERE claim_id='${id}'`).map((r) => r.stance);

  it("a second, different answer about a claim is not thanked for as if it were stored", async () => {
    const who = traveller(), { id } = claim();
    answered(await say(who, id, "agree"), 200);
    const same = await say(who, id, "agree"); answered(same, 200);
    assert.equal(same.body.deduped, true);
    const changed = await say(who, id, "unsure"); answered(changed, 409);
    assert.equal(changed.body.stance, "agree", "the answer that stands is told");
    assert.deepEqual(said(id), ["agree"]);
    answered(await say(traveller(), id, "disagree"), 200);
    assert.equal(said(id).length, 2);
  });

  it("the same answer again is the same answer, also when an earlier week holds another one", async () => {
    for (const [earlier, now] of [["agree", "disagree"], ["disagree", "agree"], ["unsure", "disagree"]] as const) {
      const who = traveller(), { id } = claim({ expires: "now()+interval '20 days'" });
      // An answer of last week stands under the id of that week, which is another one than today's.
      exec(`INSERT INTO intel_contributor_pepper(epoch,pepper) VALUES(floor(extract(epoch FROM now())/604800)::int-1,replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','')) ON CONFLICT (epoch) DO NOTHING;
        SET session_replication_role=replica;
        INSERT INTO intel_confirmations(claim_id,actor_id,stance,observed_at,created_at) SELECT '${id}',intel_contributor_token_for_pepper('${who}',epoch,pepper),'${earlier}',now()-interval '7 days',now()-interval '7 days'
          FROM intel_contributor_pepper WHERE epoch=floor(extract(epoch FROM now())/604800)::int-1; SET session_replication_role=origin`);
      const first = await say(who, id, now); answered(first, 200);
      assert.deepEqual(said(id).sort(), [earlier, now].sort());
      const again = await say(who, id, now); answered(again, 200);
      assert.equal(again.body.deduped, true, "the tap that is sent again after a lost answer");
      const changed = await say(who, id, earlier); answered(changed, 409);
      assert.equal(changed.body.stance, now, "the newest stored answer is the one that stands");
      exec(`UPDATE intel_claims SET status='expired' WHERE id='${id}'`);
      answered(await say(who, id, now), 200);
      assert.equal(said(id).length, 2);
    }
  });

  it("an answer is not thanked for while it is not known what was stored", async () => {
    const who = traveller(), { id } = claim(), ANSWERS = /SELECT .*FROM public\."intel_confirmations"/s;
    answered(await say(who, id, "agree"), 200);
    for (const at of [ANSWERS, /contributor_tokens/]) for (const stance of ["disagree", "agree"]) {
      const answer = await refusing(at, () => say(who, id, stance));
      answered(answer, 500);
      assert.equal(answer.body.retryable ?? true, true);
    }
    answered(await say(who, id, "disagree"), 409);
    answered(await say(who, id, "agree"), 200);
    const other = claim();
    answered(await refusing(/SELECT .*FROM public\."intel_claims"/s, () => say(who, other.id, "agree")), 500);
    assert.deepEqual(said(other.id), [], "a claim that cannot be read takes no answer");
    exec(`UPDATE intel_claims SET status='expired' WHERE id='${id}'`);
    answered(await refusing(ANSWERS, () => say(who, id, "agree")), 500);
    answered(await say(who, id, "agree"), 200);
    assert.deepEqual(said(id), ["agree"]);
  });

  if (withMigration) it("a claim that is replaced at the last moment takes no answer", async () => {
    const who = traveller(), { id } = claim(), STORES = /INSERT INTO public\."intel_confirmations"|public\."answer_intel_claim"/;
    const [late] = await during(STORES, () => say(who, id, "agree"), async () => exec(`UPDATE intel_claims SET status='superseded' WHERE id='${id}'`));
    answered(late, 409);
    assert.equal(late.body.reason, "claim_over");
    assert.deepEqual(said(id), []);
    const open = claim(), [, answer] = await whileOpen(`WITH u AS (UPDATE intel_claims SET status='superseded' WHERE id='${open.id}' RETURNING status) SELECT status FROM u`,
      `SELECT answer_intel_claim('${open.id}','${who}','agree','P0',now())`);
    assert.equal(answer, "claim_over", "while the replacement is being stored");
    assert.deepEqual(said(open.id), []);
    answered(await say(who, randomUUID(), "agree"), 400);
  });

  it("a claim that is over takes no answers", async () => {
    for (const over of [{ expires: "now()-interval '1 minute'" }, { status: "superseded" }, { status: "retracted" }, { status: "candidate" }]) {
      const who = traveller(), { id } = claim(over), answer = await say(who, id, "agree");
      answered(answer, 409);
      assert.deepEqual(said(id), [], JSON.stringify(over));
    }
    const who = traveller(), { id } = claim({ status: "conflicting" });
    answered(await say(who, id, "agree"), 200);
    exec(`UPDATE intel_claims SET status='expired' WHERE id='${id}'`);
    const repeat = await say(who, id, "agree"); answered(repeat, 200);
    assert.equal(repeat.body.deduped, true, "a repeat after a lost answer is answered as before");
  });

  it("an approval says what is true when the same claim is live already", async () => {
    const approve = (id: string) => call(admin, "POST", `/v1/intel/observations/${randomUUID()}/claims/approve`, { claimId: id });
    const live = claim({ by: "system" }), waiting = claim({ place: live.place, status: "candidate" });
    answered(await approve(waiting.id), 409);
    assert.equal(scalar(`SELECT status FROM intel_claims WHERE id='${waiting.id}'`), "candidate");
    const published = await approve(live.id); answered(published, 409);
    assert.equal(published.body.reason, "already_live", "what the system has published is not called this administrator's approval");
    const alone = claim({ status: "candidate" });
    answered(await approve(alone.id), 200);
    answered(await approve(alone.id), 200);
    assert.deepEqual(one(`SELECT status,promotion_source FROM intel_claims WHERE id='${alone.id}'`), { status: "active", promotion_source: "admin" });
    answered(await approve(claim({ status: "rejected" }).id), 409);
    answered(await approve(randomUUID()), 404);
  });
}

// ── Stamps: admire and showcase ──────────────────────────────────────────────

function stamps(withMigration: boolean) {
  function collected(owner: string, n: number): string[] {
    const definition = randomUUID(), ids = Array.from({ length: n }, () => randomUUID());
    exec(`INSERT INTO stamp_definitions(id,slug,name,stamp_type,category,is_active,is_repeatable) VALUES('${definition}','s-${definition}','Lisbon','city','place',true,true);
      ${ids.map((id) => `INSERT INTO user_stamps(id,user_id,stamp_definition_id,source_type,source_id,city) VALUES('${id}','${owner}','${definition}','test','${randomUUID()}','Lisbon');`).join("\n")}`);
    return ids;
  }
  it("a double tap on 'admire' is admired once, and both are told so", async () => {
    const owner = person("choicestamp"), fan = person("choicefan"), [stamp] = collected(owner, 1) as [string];
    const tap = () => call(fan, "POST", `/stamps/${stamp}/admire`);
    const [late, first] = await during(/INSERT INTO public\."stamp_admires"/, tap, tap);
    answered(first, 201); answered(late, 200);
    assert.deepEqual(late.body, { admired: true, duplicate: true });
    await settled();
    assert.equal(count(`stamp_admires WHERE user_stamp_id='${stamp}'`), 1);
    assert.equal(count(`notifications WHERE user_id='${owner}' AND event_type='passport.stamp_admired'`), 1);
  });

  const save = (owner: string, ids: string[]) => () => call(owner, "PUT", "/stamps/showcase", { userStampIds: ids });
  const shown = (owner: string) => rows(`SELECT user_stamp_id FROM user_stamp_showcase WHERE user_id='${owner}' ORDER BY rank,id`).map((r) => r.user_stamp_id);
  const STORES = /INSERT INTO public\."user_stamp_showcase"|public\."replace_stamp_showcase"/;
  it("the same showcase saved twice at once is stored once, and both are told so", async () => {
    const owner = person("choicestamp"), ids = collected(owner, 4);
    const [late, first] = await during(STORES, save(owner, ids), save(owner, ids));
    answered(first, 200); answered(late, 200);
    assert.deepEqual(late.body, first.body);
    assert.deepEqual(shown(owner), ids);
    answered(await save(owner, [...ids].reverse())(), 200);
    assert.deepEqual(shown(owner), [...ids].reverse());
    answered(await save(owner, [])(), 200);
    assert.deepEqual(shown(owner), []);
    answered(await save(owner, collected(person("choicestamp"), 1))(), 400);
  });

  if (!withMigration) it("a showcase that cannot be read back is an error, not a change made on another device", async () => {
    const owner = person("choicestamp"), ids = collected(owner, 4);
    const [late, first] = await refusing(/SELECT .*"rank".*FROM public\."user_stamp_showcase"/s, () => during(STORES, save(owner, ids), save(owner, ids)));
    answered(first, 200); answered(late, 500);
    assert.deepEqual(shown(owner), ids);
  });

  if (withMigration) it("two different showcases saved at once are never mixed: the later one stands", async () => {
    const owner = person("choicestamp"), all = collected(owner, 9), four = all.slice(0, 4), five = all.slice(4);
    const [late, newer] = await during(STORES, save(owner, five), save(owner, four));
    answered(newer, 200); answered(late, 409);
    assert.deepEqual(shown(owner), four);
    const [lateAgain, cleared] = await during(STORES, save(owner, five), save(owner, []));
    answered(cleared, 200); answered(lateAgain, 409);
    assert.deepEqual(shown(owner), [], "a showcase that was emptied meanwhile stays empty");
    answered(await save(owner, five)(), 200);
    assert.deepEqual(shown(owner), five);
    const [revoked] = await during(/public\."replace_stamp_showcase"/, save(owner, four), async () => exec(`UPDATE user_stamps SET is_revoked=true WHERE id='${four[0]}'`));
    answered(revoked, 400);
    assert.deepEqual(shown(owner), five, "a stamp taken back meanwhile is not shown");

    const replace = (who: string, ids: string[], second: number) => `SELECT replace_stamp_showcase('${who}','{${ids}}','2026-01-01 00:00:0${second}+00',NULL)`;
    const other = person("choicestamp"), nine = collected(other, 9);
    assert.deepEqual(await whileOpen(replace(other, nine.slice(0, 4), 1), replace(other, nine.slice(4), 2)), ["saved", "saved"]);
    assert.deepEqual(shown(other), nine.slice(4), "the later one is not mixed with the one that was still being stored");
    assert.deepEqual(await whileOpen(replace(owner, five, 1), replace(owner, five, 2)), ["saved", "saved"]);
  });
}

// ── Featured posts ───────────────────────────────────────────────────────────

function featured() {
  function post(author = person("choicecreator"), video = false) {
    const id = randomUUID();
    exec(`INSERT INTO posts(id,author_id,content,visibility,status,post_status,has_video,primary_media_type) VALUES('${id}','${author}','Hello','public','active','published',${video},'${video ? "video" : "image"}')`);
    return { id, author, approve: (who = admin) => call(who, "POST", `/admin/featured/approve/${id}`, { category: "best_photo" }),
      revoke: () => call(admin, "POST", `/admin/featured/revoke/${id}`, { category: "best_photo" }),
      accept: () => call(author, "POST", `/admin/featured/accept-permission/${id}`, {}), decline: () => call(author, "POST", `/admin/featured/decline-permission/${id}`, {}),
      status: () => scalar(`SELECT status FROM portava_featured WHERE post_id='${id}' AND category='best_photo'`), counted: () => Number(scalar(`SELECT coalesce(featured_count,0) FROM profiles WHERE id='${author}'`)) };
  }
  const STORES = /(INSERT INTO|UPDATE) public\."portava_featured"/;

  it("a late approval does not take a video down that its creator has agreed to", async () => {
    const p = post(undefined, true);
    answered(await p.approve(), 201);
    assert.equal(p.status(), "pending_permission");
    const [late, agreed] = await during(STORES, () => p.approve(admin2), p.accept);
    answered(agreed, 200); answered(late, 200);
    assert.equal(late.body.status, "live");
    assert.equal(p.status(), "live");
    assert.equal(p.counted(), 1);
    const again = await p.accept();
    answered(again, 200);
    assert.equal(again.body.featured.status, "live", "Accept again after a lost answer");
    answered(await p.decline(), 404);
    assert.equal(p.counted(), 1);
  });

  it("a creator who declines again is told the same", async () => {
    const p = post(undefined, true);
    answered(await p.approve(), 201);
    const [late, declined] = await during(STORES, () => p.approve(admin2), p.decline);
    answered(declined, 200);
    assert.equal(late.status, 409, got(late));
    assert.equal(p.status(), "declined");
    answered(await p.decline(), 200);
    answered(await p.accept(), 404);
    assert.equal(p.status(), "declined");
    answered(await p.approve(), 201);
    assert.equal(p.status(), "pending_permission", "asking again later is possible");
  });

  it("an answer that names no entry is not taken for the answer about another one", async () => {
    const at = (id: string, category: string) => scalar(`SELECT status FROM portava_featured WHERE post_id='${id}' AND category='${category}'`);
    const set = (id: string, category: string, status: string) => exec(`INSERT INTO portava_featured(post_id,category,status,approved_by) VALUES('${id}','${category}','${status}','${admin}')`);
    const mixed = post();
    set(mixed.id, "best_photo", "declined"); set(mixed.id, "best_adventure", "live");
    answered(await mixed.decline(), 404);
    answered(await mixed.accept(), 404);
    assert.deepEqual([at(mixed.id, "best_photo"), at(mixed.id, "best_adventure")], ["declined", "live"]);
    const say = (answer: string, body: Row) => call(mixed.author, "POST", `/admin/featured/${answer}-permission/${mixed.id}`, body);
    answered(await say("decline", { category: "best_photo" }), 200);
    answered(await say("accept", { category: "best_adventure" }), 200);
    answered(await say("decline", { featuredId: scalar(`SELECT id FROM portava_featured WHERE post_id='${mixed.id}' AND category='best_photo'`) }), 200);
    for (const [status, answer] of [["declined", "decline"], ["live", "accept"]] as const) {
      const both = post();
      set(both.id, "best_photo", status); set(both.id, "best_adventure", status);
      answered(await both[answer](), 200);
      answered(await both[answer === "accept" ? "decline" : "accept"](), 404);
    }
  });

  it("a post that two administrators approve at once is counted once", async () => {
    for (const earlier of [false, true]) {
      const p = post();
      if (earlier) { answered(await p.approve(), 201); answered(await p.revoke(), 200); }
      const [late, first] = await during(STORES, () => p.approve(admin2), () => p.approve());
      answered(first, 201); answered(late, 200);
      assert.equal(late.body.featured.id, first.body.featured.id);
      assert.equal(p.counted(), 1);
      answered(await p.revoke(), 200);
      assert.equal(p.counted(), 0);
    }
  });

  it("the count follows what 'reseed' makes live, and an entry deleted twice is taken off once", async () => {
    const official = scalar("SELECT id FROM profiles WHERE handle='portava'") ?? person("choiceofficial");
    exec(`UPDATE profiles SET handle='portava' WHERE id='${official}'`);
    exec(`DELETE FROM portava_featured WHERE post_id IN (SELECT id FROM posts WHERE author_id='${official}'); UPDATE profiles SET featured_count=0 WHERE id='${official}'`);
    const p = post(official); post(official); // two live posts, so that a second removal would show in the count
    const live = () => count(`portava_featured f JOIN posts p ON p.id=f.post_id WHERE p.author_id='${official}' AND f.status='live'`);
    const reseed = () => call(admin, "POST", "/admin/featured/reseed");
    const [late, first] = await during(STORES, reseed, reseed);
    answered(first, 200); answered(late, 200);
    assert.equal(first.body.seeded, live()); assert.equal(late.body.seeded, 0, got(late));
    assert.equal(p.counted(), live());
    const entry = one(`SELECT id,post_id,category FROM portava_featured WHERE post_id='${p.id}'`);
    answered(await call(admin, "POST", `/admin/featured/revoke/${p.id}`, { category: entry.category }), 200);
    assert.equal(p.counted(), live());
    assert.equal((await reseed()).body.seeded, 1, "its purpose: entries that were taken back by mistake return");
    assert.equal(p.counted(), live());
    const remove = () => call(admin, "DELETE", `/admin/featured/${entry.id}`);
    const [lateRemoval, removed] = await during(/DELETE FROM public\."portava_featured"/, remove, remove);
    answered(removed, 204); answered(lateRemoval, 204);
    assert.equal(live(), 1);
    assert.equal(p.counted(), 1);
  });
}

// ── Memories and tags ────────────────────────────────────────────────────────

function memories() {
  it("a memory sent again after a lost answer is one memory", async () => {
    const who = person("choicememory"), key = randomUUID(), body = { title: "Sunrise", city: "Lisbon" };
    const create = (as = who, over: Row = {}, idempotencyKey: string | null = key) => call(as, "POST", "/me/passport/memories", { ...body, ...over }, idempotencyKey ? { "idempotency-key": idempotencyKey } : {});
    setFlag("passport_contribution_events_enabled", true);
    const [late, first] = await during(/INSERT INTO public\."passport_memories"/, create, create);
    answered(first, 201); answered(late, 201);
    await settled();
    assert.equal(count(`passport_contribution_events WHERE user_id='${who}'`), 1, "and one contribution");
    setFlag("passport_contribution_events_enabled", false);
    assert.equal(late.body.memory.id, first.body.memory.id);
    assert.deepEqual((await create()).body, first.body);
    const stored = () => count(`passport_memories WHERE user_id='${who}'`);
    assert.equal(stored(), 1);
    answered(await create(who, { title: "Sunset" }), 201);
    assert.equal(stored(), 2, "a memory with other words is another one, also when an app reuses its key");
    const another = await create(person("choicememory")); answered(another, 201);
    assert.notEqual(another.body.memory.id, first.body.memory.id, "a key belongs to one person");
    answered(await create(who, {}, null), 201); answered(await create(who, {}, null), 201);
    assert.equal(stored(), 4, "without a key every request is a memory of its own, as before");
  });

  it("accepting or dismissing a suggestion again gets the same answer", async () => {
    const who = person("choicememory"), stranger = person("choicememory");
    const suggestion = () => { const id = randomUUID(); exec(`INSERT INTO passport_memories(id,user_id,title,status) VALUES('${id}','${who}','Old town','suggested')`); return id; };
    const tap = (id: string, what: string, as = who) => call(as, "POST", `/me/passport/suggestions/${id}/${what}`, {});
    const status = (id: string) => scalar(`SELECT status FROM passport_memories WHERE id='${id}'`);
    const kept = suggestion(), first = await tap(kept, "accept"); answered(first, 200);
    assert.deepEqual(await tap(kept, "accept"), first);
    answered(await tap(kept, "dismiss"), 404);
    assert.equal(status(kept), "active");
    const gone = suggestion();
    answered(await tap(gone, "dismiss"), 204); answered(await tap(gone, "dismiss"), 204);
    answered(await tap(gone, "accept"), 404);
    assert.equal(status(gone), "dismissed");
    answered(await tap(kept, "accept", stranger), 404); answered(await tap(gone, "dismiss", stranger), 404); answered(await tap(randomUUID(), "accept"), 404);
  });

  it("approving a tag twice is approved, and a removed tag is not", async () => {
    const tagger = person("choicetagger"), tagged = person("choicetagged");
    const tag = () => { const id = randomUUID(); exec(`SET session_replication_role=replica; INSERT INTO tags(id,source_type,source_id,tagger_id,tagged_user_id,status) VALUES('${id}','post','${randomUUID()}','${tagger}','${tagged}','pending')`); return id; };
    const approve = (id: string) => () => call(tagged, "POST", `/tags/${id}/approve`), at = /UPDATE public\."tags"/;
    const twice = tag(), [late, first] = await during(at, approve(twice), approve(twice));
    answered(first, 200); answered(late, 200);
    assert.deepEqual(late.body, { ok: true, tagId: twice, status: "approved", alreadyApproved: true });
    const removed = tag(), [tooLate] = await during(at, approve(removed), async () => exec(`UPDATE tags SET suppressed=true,suppressed_at=now() WHERE id='${removed}'`));
    answered(tooLate, 409);
    assert.match(tooLate.body.message, /This tag was removed/);
    assert.equal(scalar(`SELECT status FROM tags WHERE id='${removed}'`), "pending");
  });
}

// ── Pictures of stamps ───────────────────────────────────────────────────────

function pictures() {
  function entry(status = "pending_artwork", candidates = 1) {
    const id = randomUUID(), versions = Array.from({ length: candidates }, () => randomUUID());
    exec(`INSERT INTO universal_stamp_catalog(id,canonical_location_key,stamp_type,display_name,country,city,status) VALUES('${id}','key-${id}','city','Lisbon','Portugal','Lisbon','${status}');
      ${versions.map((v, i) => `INSERT INTO stamp_artwork_versions(id,catalog_id,status,public_url,created_at) VALUES('${v}','${id}','candidate','https://files.invalid/${v}.png',now()-interval '${i} minutes');`).join("\n")}`);
    return { id, versions, stored: () => one(`SELECT status,active_version_id AS picture FROM universal_stamp_catalog WHERE id='${id}'`),
      version: (v: string) => scalar(`SELECT status FROM stamp_artwork_versions WHERE id='${v}'`),
      reject: () => call(admin2, "PATCH", `/admin/stamps/catalog/${id}/reject`, { reason: "Not a real place" }),
      regenerate: () => call(admin, "POST", `/admin/stamps/catalog/${id}/regenerate`, {}),
      activate: (versionId: string) => call(admin, "PATCH", `/admin/stamps/catalog/${id}/activate-version`, { versionId }) };
  }
  const bulk = (body: Row = {}) => call(admin, "POST", "/admin/stamps/artwork/approve-candidates", body);
  const resultFor = (a: Answer, id: string) => a.body.results.filter((r: Row) => r.catalogId === id).map((r: Row) => r.action);

  it("the bulk approval leaves out what an administrator has rejected", async () => {
    exec("UPDATE stamp_artwork_versions SET status='archived' WHERE status='candidate'");
    const good = entry(), rejected = entry("rejected");
    assert.deepEqual(resultFor(await bulk({ dryRun: true }), rejected.id), ["skipped"]);
    const answer = await bulk(); answered(answer, 200);
    assert.deepEqual([resultFor(answer, good.id), resultFor(answer, rejected.id)], [["approved"], ["skipped"]]);
    assert.deepEqual(good.stored(), { status: "approved", picture: good.versions[0] });
    assert.deepEqual(rejected.stored(), { status: "rejected", picture: null });
    exec("UPDATE stamp_artwork_versions SET status='archived' WHERE status='candidate'");

    for (const [at, meanwhile] of [
      [/UPDATE public\."stamp_artwork_versions"/, (e: ReturnType<typeof entry>) => async () => exec(`UPDATE stamp_artwork_versions SET status='rejected' WHERE id='${e.versions[0]}'`)],
      [/UPDATE public\."stamp_artwork_versions"/, (e: ReturnType<typeof entry>) => e.reject],
      [/UPDATE public\."universal_stamp_catalog"/, (e: ReturnType<typeof entry>) => e.reject],
    ] as [RegExp, (e: ReturnType<typeof entry>) => () => Promise<unknown>][]) {
      const e = entry(), [late] = await during(at, bulk, meanwhile(e));
      answered(late, 200);
      assert.deepEqual(resultFor(late, e.id), ["skipped"], got(late));
      assert.equal(late.body.approved, 0);
      assert.notEqual(e.stored().status, "approved");
      assert.equal(e.stored().picture, null);
      assert.notEqual(e.version(e.versions[0]!), "approved", "the picture is not left approved without its stamp");
      exec(`UPDATE stamp_artwork_versions SET status='archived' WHERE catalog_id='${e.id}'`);
    }
  });

  it("the picture that is shown stays approved when the bulk approval was slower than its activation", async () => {
    const e = entry(), v = e.versions[0]!;
    const [late, activated] = await during(/UPDATE public\."universal_stamp_catalog"/, bulk, () => e.activate(v));
    answered(activated, 200); answered(late, 200);
    assert.deepEqual(resultFor(late, e.id), ["skipped"]);
    assert.deepEqual(e.stored(), { status: "approved", picture: v });
    assert.equal(e.version(v), "approved");
    answered(await e.regenerate(), 200);
    assert.equal(e.version(v), "approved", "new pictures are wanted: the one that is shown is not put away for it");
    exec(`UPDATE stamp_generation_queue SET status='archived' WHERE catalog_id='${e.id}'`);
  });

  it("a publication whose answer is lost is a publication", async () => {
    const e = entry(), v = e.versions[0]!, STAMP = /UPDATE public\."universal_stamp_catalog"/, PICTURE = /UPDATE public\."stamp_artwork_versions"/;
    const answer = await unheard(STAMP, bulk); answered(answer, 200);
    assert.deepEqual([e.stored(), e.version(v)], [{ status: "approved", picture: v }, "approved"]);
    assert.deepEqual(resultFor(answer, e.id), ["approved"], got(answer));
    answered(await e.regenerate(), 200);
    assert.equal(e.version(v), "approved", "the picture that is shown is not put away");
    exec(`UPDATE stamp_generation_queue SET status='archived' WHERE catalog_id='${e.id}'`);

    const late = entry(), y = late.versions[0]!, LOOKS = /SELECT .*FROM public\."universal_stamp_catalog"/s;
    assert.deepEqual(resultFor(await unheard(STAMP, async () => (await during(STAMP, bulk, async () => { meeting = { at: LOOKS, go: late.reject }; }))[0]), late.id), ["skipped"]);
    assert.deepEqual([late.stored(), late.version(y)], [{ status: "rejected", picture: y }, "approved"], "rejected by the time it looks again");

    const unread = entry(), w = unread.versions[0]!;
    await unheard(STAMP, () => during(STAMP, bulk, async () => { refused = LOOKS; })).finally(() => { refused = null; });
    assert.deepEqual([unread.stored(), unread.version(w)], [{ status: "approved", picture: w }, "approved"], "a picture is not taken back while nobody knows whether it is shown");

    const first = entry(), x = first.versions[0]!;
    assert.deepEqual(resultFor(await unheard(PICTURE, bulk), first.id), ["skipped"]);
    assert.deepEqual([first.stored().status, first.version(x)], ["pending_artwork", "candidate"], "nothing is shown: the picture can still be approved");
    assert.deepEqual(resultFor(await bulk(), first.id), ["approved"]);
  });

  it("a late activation does not undo the activation of another picture", async () => {
    const e = entry("pending_artwork", 3), [a, b, c] = e.versions as [string, string, string], at = /UPDATE public\."universal_stamp_catalog"/;
    answered(await e.activate(c), 200);
    const [late, newer] = await during(at, () => e.activate(a), () => e.activate(b));
    answered(newer, 200); answered(late, 409);
    assert.deepEqual(e.stored(), { status: "approved", picture: b });
    const [again, first] = await during(at, () => e.activate(a), () => e.activate(a));
    answered(first, 200); answered(again, 200);
    assert.equal(again.body.entry.active_version_id, a, "the same activation twice is one success");
    const fresh = entry("pending_artwork", 2), [lateFirst] = await during(at, () => fresh.activate(fresh.versions[0]!), () => fresh.activate(fresh.versions[1]!));
    answered(lateFirst, 409);
    assert.equal(fresh.stored().picture, fresh.versions[1]);
    assert.equal((await refusing(/SELECT .*FROM public\."universal_stamp_catalog"/s, () => e.activate(b))).status, 500, "nothing is decided about a stamp that cannot be read");
    assert.equal(e.stored().picture, a);
  });

  it("activating a picture that was approved earlier makes it the picture", async () => {
    const e = entry("pending_artwork", 2), [a, b] = e.versions as [string, string];
    const log = () => count(`stamp_admin_audit_log WHERE catalog_id='${e.id}' AND action='activate_version'`);
    for (const v of [a, b, a]) {
      const answer = await e.activate(v); answered(answer, 200);
      assert.equal(answer.body.entry.active_version_id, v);
      assert.deepEqual(e.stored(), { status: "approved", picture: v });
    }
    assert.equal(log(), 3);
    answered(await e.activate(a), 200);
    assert.equal(log(), 3, "the same request again changes and records nothing");
    answered(await e.reject(), 200);
    answered(await e.activate(a), 200);
    assert.deepEqual(e.stored(), { status: "approved", picture: a });
    const [late] = await during(/UPDATE public\."universal_stamp_catalog"/, () => e.activate(b), e.reject);
    answered(late, 409);
    assert.deepEqual(e.stored(), { status: "rejected", picture: a }, "a rejection that came meanwhile is newer");
  });

  let whilePainting: (() => Promise<unknown>) | null = null, painted = 0;
  const provider: StampImageProvider = { async generate(_prompt: any, n: number) {
    painted += 1;
    const go = whilePainting; whilePainting = null; await go?.();
    return Array.from({ length: n }, (_v, i) => ({ url: `data:image/svg+xml;base64,${Buffer.from(`<svg>${i}</svg>`).toString("base64")}`, metadata: { model: "placeholder" } })) as any;
  } } as any;
  const queued = (id: string, by = "earn") => exec(`INSERT INTO stamp_generation_queue(catalog_id,status,priority,triggered_by_action) VALUES('${id}','queued',0,'${by}')`);
  const jobs = (id: string) => rows(`SELECT status FROM stamp_generation_queue WHERE catalog_id='${id}' ORDER BY created_at`).map((r) => r.status);
  /** The worker with pictures that cost nothing, and no other job in the queue. */
  const worker = () => { _setTestStampImageProvider(provider); exec("UPDATE stamp_generation_queue SET status='archived' WHERE status IN ('queued','generating')"); };

  it("the picture worker does not publish a stamp that an administrator has rejected", async () => {
    worker();
    const wanted = entry("pending_artwork", 0); queued(wanted.id);
    assert.equal((await runGenerationCycle()).processed, true);
    assert.equal(wanted.stored().status, "approved");

    const early = entry("pending_artwork", 0); queued(early.id);
    answered(await early.reject(), 200);
    await runGenerationCycle();
    assert.deepEqual(early.stored(), { status: "rejected", picture: null }, "rejected before the picture was begun");
    assert.deepEqual(jobs(early.id), ["archived"]);

    const old = entry("rejected", 0); queued(old.id);
    await runGenerationCycle();
    assert.deepEqual(old.stored(), { status: "rejected", picture: null }, "rejected before this was held");
    assert.deepEqual(jobs(old.id), ["archived"]);

    for (const auto of [true, false]) {
      setFlag("stamp_auto_approve_artwork", auto);
      const e = entry("pending_artwork", 0); queued(e.id);
      whilePainting = e.reject;
      await runGenerationCycle();
      assert.deepEqual(e.stored(), { status: "rejected", picture: null }, `rejected while it was painted, automatic approval ${auto}`);
      assert.deepEqual(jobs(e.id), ["review_required"]);
      assert.equal(count(`stamp_artwork_versions WHERE catalog_id='${e.id}' AND status='approved'`), 0);
    }
    setFlag("stamp_auto_approve_artwork", true);

    const last = entry("pending_artwork", 0); queued(last.id);
    await during(/UPDATE public\."universal_stamp_catalog"/, () => runGenerationCycle(), last.reject);
    assert.deepEqual(last.stored(), { status: "rejected", picture: null }, "rejected at the last moment");
    assert.equal(count(`stamp_artwork_versions WHERE catalog_id='${last.id}' AND status='approved'`), 0);

    // An administrator asks for new pictures of a rejected stamp, as before.
    answered(await call(admin, "POST", `/admin/stamps/catalog/${last.id}/regenerate`, {}), 200);
    await runGenerationCycle();
    assert.equal(last.stored().status, "approved");
    // New pictures of a stamp that is shown replace the old one.
    const before = last.stored().picture;
    exec(`UPDATE stamp_generation_queue SET status='archived' WHERE catalog_id='${last.id}'`); queued(last.id, "style_version_sweep");
    await runGenerationCycle();
    assert.equal(last.stored().status, "approved");
    assert.notEqual(last.stored().picture, before);
  });

  it("pictures that are asked for again while the rejection is not through yet are painted", async () => {
    worker();
    const AFTER_REJECTION = /UPDATE public\."stamp_generation_queue"|INSERT INTO public\."stamp_admin_audit_log"/;
    for (const waiting of [false, true]) {
      const e = entry("pending_artwork", 0);
      if (waiting) queued(e.id);
      const [rejected, wantedAgain] = await during(AFTER_REJECTION, e.reject, e.regenerate);
      answered(rejected, 200); answered(wantedAgain, 200);
      assert.equal(e.stored().status, "pending_artwork");
      await runGenerationCycle();
      assert.equal(e.stored().status, "approved", `a job was waiting before: ${waiting}`);
    }
  });

  it("pictures that are asked for again while the worker finds the stamp rejected are painted", async () => {
    worker();
    for (const at of [/UPDATE public\."stamp_generation_queue".*"archived"/s, /UPDATE public\."stamp_generation_queue".*"generating"/s]) {
      const e = entry("rejected", 0); queued(e.id);
      const [, wantedAgain] = await during(at, () => runGenerationCycle(), e.regenerate);
      answered(wantedAgain, 200);
      await runGenerationCycle();
      assert.equal(e.stored().status, "approved", String(at));
      exec(`UPDATE stamp_generation_queue SET status='archived' WHERE catalog_id='${e.id}'`);
    }
  });

  it("'regenerate' leaves the pictures alone that the worker has just stored", async () => {
    worker();
    const states = (id: string) => rows(`SELECT status FROM stamp_artwork_versions WHERE catalog_id='${id}' ORDER BY status`).map((r) => r.status);
    for (const at of [/UPDATE public\."stamp_artwork_versions"/, /UPDATE public\."universal_stamp_catalog"/]) {
      const e = entry("pending_artwork", 1), old = e.versions[0]!; queued(e.id);
      exec(`UPDATE stamp_artwork_versions SET created_at=now()-interval '1 day' WHERE id='${old}'`);
      const [, again] = await during(at, () => runGenerationCycle(), e.regenerate);
      answered(again, 200);
      assert.equal(e.stored().status, "approved", `${at}: ${JSON.stringify([e.stored(), jobs(e.id), states(e.id)])}`);
      assert.equal(e.version(e.stored().picture), "approved");
      assert.equal(e.version(old), "archived", "an older picture is put away");
    }
    // The worker waits for an administrator here: there is something to look at.
    setFlag("stamp_auto_approve_artwork", false);
    const byHand = entry("pending_artwork", 0); queued(byHand.id);
    answered((await during(/UPDATE public\."stamp_generation_queue".*"review_required"/s, () => runGenerationCycle(), byHand.regenerate))[1], 200);
    assert.deepEqual([states(byHand.id), jobs(byHand.id)], [["candidate", "candidate", "candidate"], ["review_required"]]);
    // Once the job is through, its pictures are the old ones.
    answered(await byHand.regenerate(), 200);
    assert.deepEqual([states(byHand.id), jobs(byHand.id)], [["archived", "archived", "archived"], ["archived", "queued"]]);
    exec(`UPDATE stamp_generation_queue SET status='archived' WHERE catalog_id='${byHand.id}'`);
    setFlag("stamp_auto_approve_artwork", true);
  });

  it("pictures that are asked for again while a stamp that was shown is repainted are published", async () => {
    worker();
    const e = entry("pending_artwork", 1); answered(await e.activate(e.versions[0]!), 200);
    queued(e.id, "style_version_sweep");
    whilePainting = async () => { answered(await e.reject(), 200); answered(await e.regenerate(), 200); };
    await runGenerationCycle();
    await runGenerationCycle();
    assert.equal(e.stored().status, "approved", JSON.stringify([e.stored(), jobs(e.id)]));
    assert.notEqual(e.stored().picture, e.versions[0]);
    assert.equal(e.version(e.stored().picture), "approved");
  });

  it("a stamp that is merged, comes back and is merged again hands its earns over once", async () => {
    worker();
    const [from, into] = [entry("approved", 0), entry("approved", 0)];
    const earned = (id: string) => Number(scalar(`SELECT earn_count FROM universal_stamp_catalog WHERE id='${id}'`));
    const merge = () => call(admin, "POST", `/admin/stamps/catalog/${from.id}/merge-into/${into.id}`, {});
    exec(`UPDATE universal_stamp_catalog SET earn_count=5 WHERE id IN ('${from.id}','${into.id}')`);
    answered(await merge(), 200); answered(await merge(), 200);
    assert.equal(earned(into.id), 10);
    answered(await from.regenerate(), 200);
    exec(`UPDATE universal_stamp_catalog SET earn_count=earn_count+1 WHERE id='${from.id}'`); // somebody earns it after it came back
    answered(await merge(), 200);
    assert.equal(earned(into.id), 11, "the five that were handed over the first time are not counted again");
  });

  it("no picture is painted for a stamp that was rejected after somebody asked for new ones", async () => {
    worker();
    const refusedLater = entry("rejected", 0);
    answered(await refusedLater.regenerate(), 200); answered(await refusedLater.reject(), 200);
    const paintedBefore = painted;
    await runGenerationCycle();
    assert.deepEqual([painted, refusedLater.stored().status], [paintedBefore, "rejected"]);
  });

  it("what 'requeue' and 'regenerate' have painted for a stamp that was put away is also published", async () => {
    worker();
    for (const status of ["rejected", "archived"]) for (const how of ["requeue", "regenerate"]) {
      const e = entry(status, 0), job = randomUUID();
      if (how === "requeue") {
        exec(`INSERT INTO stamp_generation_queue(id,catalog_id,status,triggered_by_action) VALUES('${job}','${e.id}','permanently_failed','earn')`);
        const requeue = () => call(admin, "POST", `/admin/stamps/queue/${job}/requeue`, {});
        answered(await refusing(/UPDATE public\."universal_stamp_catalog"/, requeue), 500);
        assert.deepEqual([e.stored().status, jobs(e.id)], [status, ["permanently_failed"]], "nothing is queued that would not be painted");
        answered(await requeue(), 200);
        answered(await requeue(), 404);
      } else answered(await e.regenerate(), 200);
      await runGenerationCycle();
      assert.equal(e.stored().status, "approved", `${how} of a stamp that was ${status}`);
    }
  });
}

for (const withMigration of [false, true]) describe(`the newer choice stands ${withMigration ? "with" : "without"} 4484`, { skip, timeout: 600_000 }, () => {
  const copy = `newer_choice_${withMigration ? "with" : "without"}_${process.pid}`;
  before(() => open(copy, withMigration));
  after(() => close(copy));
  eventShares(withMigration);
  devices(withMigration);
  profiles(withMigration);
  claims(withMigration);
  stamps(withMigration);
  featured();
  memories();
  pictures();
  it("asks the database for nothing it does not have", () => assert.deepEqual(bridge.unmodelled, []));
});

describe("4484: apply, apply again, undo, apply again", { skip, timeout: 300_000 }, () => {
  const copy = `newer_choice_files_${process.pid}`, NAMES = ["create_event_passport_share", "stop_event_passport_share", "settle_push_token", "copy_profile_visibility", "replace_stamp_showcase", "answer_intel_claim"];
  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    if (installed()) run(UNDO);
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });
  const there = () => count(`pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${NAMES.map((n) => `'${n}'`).join(",")})`);

  it("keeps the rows, may be run twice, and only the server may use what it adds", () => {
    const who = seedUser("choicerow"), host = seedUser("choicerow"), event = randomUUID();
    exec(`INSERT INTO events(id,title,host_id,state,starts_at,ends_at) VALUES('${event}','Rooftop','${host}','started',now(),now()+interval '3 hours');
      INSERT INTO event_passport_shares(user_id,event_id,token,expires_at) VALUES('${who}','${event}','${"a".repeat(40)}',now()+interval '1 hour');
      INSERT INTO notification_devices(user_id,push_token) VALUES('${who}','ExponentPushToken[row]');
      INSERT INTO profile_privacy_settings(user_id,profile_visibility) VALUES('${who}','private')`);
    const all = () => ["event_passport_shares", "notification_devices", "profile_privacy_settings", "user_privacy_settings", "user_stamp_showcase"].map((t) => scalar(`SELECT coalesce(json_agg(t ORDER BY t::text),'[]') FROM ${t} t`));
    const rowsBefore = all();
    for (const [step, sql, n] of [["apply", APPLY, 6], ["again", APPLY, 6], ["undo", UNDO, 0], ["apply after the undo", APPLY, 6]] as const) {
      run(sql);
      assert.equal(there(), n, step);
      assert.deepEqual(all(), rowsBefore, step);
    }
    for (const role of ["anon", "authenticated"]) {
      assert.equal(count(`pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${NAMES.map((n) => `'${n}'`).join(",")}) AND has_function_privilege('${role}',oid,'EXECUTE')`), 0, role);
    }
  });

  it("refuses a function that it does not know, in both directions", () => {
    exec("CREATE OR REPLACE FUNCTION public.copy_profile_visibility(p_user_id uuid) RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN 'later'; END $$");
    for (const [sql, says] of [[APPLY, /PRECONDITION FAILED \(4484\)/], [UNDO, /is not the text of 4484/]] as const) {
      const r = psql(sql);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, says);
    }
    assert.equal(scalar("SELECT public.copy_profile_visibility(NULL)"), "later", "nothing was overwritten");
  });
});

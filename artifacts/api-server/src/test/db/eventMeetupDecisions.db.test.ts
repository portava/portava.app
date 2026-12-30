/**
 * Events, meetups and what is added from them to a trip: the same tap again gets the same answer and has one effect, a
 * late answer does not undo a newer decision, and nobody is told that something worked that was not stored. Over HTTP
 * through the real routes and PostgreSQL, on two structures:
 *
 *   without 4480   a copy of the database this suite is given, with 4480 taken out where it is installed
 *   with 4480      every check, also those that only the database can hold
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after
 * everything it has read. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions. PostgREST is
 * postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { runEventStartPass } from "../../lib/eventLifecycle.js";
import { runSweep } from "../../lib/eventWaitlistSweeper.js";
import { onceId } from "../../routes/meetups.js";
import { _setTestFetch } from "../../lib/push.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

process.env.SESSION_SECRET ??= "event-decisions-suite-secret"; // the server does not start without one
const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const GEM_FILENAME = "4500_private_gem_plan_items.sql";
const gemMigration = () => file(`../../migrations/${GEM_FILENAME}`);
const MIGRATION = () => file("../../migrations/4480_event_and_meetup_decisions.sql")
  + "\n" + gemMigration();
const ROLLBACK = () => file("../../../../../db/rollback/2026-12-28-4480-event-and-meetup-decisions-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.meetup_invites_open_meetup()') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, asked = 0;
const signedIn: Record<string, string> = {};
const pushed: string[] = [];
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    asked += 1;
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
async function during<A, T>(at: RegExp, first: () => Promise<A>, second: () => Promise<T>): Promise<[A, T]> {
  let other: Promise<T> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** Holds the statement `at` back until `first` has answered: an answer that waits for it never comes. */
async function answersBefore<A>(at: RegExp, first: () => Promise<A>): Promise<A> {
  let release = () => {}, held = false, timer: ReturnType<typeof setTimeout> | undefined;
  const gate = new Promise<void>((ok) => { release = ok; }), late = new Promise<null>((ok) => { timer = setTimeout(() => ok(null), 20_000); });
  meeting = { at, go: () => { held = true; return gate; } };
  const mine = first();
  try {
    const answer = await Promise.race([mine, late]);
    assert.ok(answer, `the answer waits for ${at}`);
    for (let i = 0; !held && i < 5000; i += 1) await new Promise((ok) => setTimeout(ok, 1));
    assert.ok(held, `${at} was never sent`);
    return answer;
  } finally { clearTimeout(timer); meeting = null; release(); await mine; await settled(); }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

/** What the database does while it refuses every new row of a table: the write fails, and what was stored before it stays. */
async function refusing<T>(table: string, what: () => Promise<T>): Promise<T> {
  exec(`CREATE FUNCTION public.dec_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$;
    CREATE TRIGGER dec_refuse BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.dec_refuse()`);
  try { return await what(); } finally { exec(`DROP TRIGGER dec_refuse ON public.${table}; DROP FUNCTION public.dec_refuse()`); }
}

const FLAGS = ["events_enabled", "events_chat_enabled", "events_waitlist_enabled", "COMPASS_ENABLED", "hidden_gems_enabled", "events_trust_gates_enabled"];
async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration) {
    if (!installed()) run(MIGRATION());
    else run(gemMigration());
  } else if (installed()) {
    // The local harness applies SQL without deployment receipts. Reapply 4500
    // on this clone and record exactly those bytes. A conflicting receipt must
    // still fail the rollback's own checksum check.
    const sql = gemMigration();
    run(sql);
    const checksum = createHash("sha256").update(sql).digest("hex");
    exec(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by)
      VALUES ('${GEM_FILENAME}', '${checksum}', 'ci') ON CONFLICT (filename) DO NOTHING`);
    run(file("../../../../../db/rollback/2026-12-29-4500-private-gem-plan-items-rollback.sql"));
    assert.equal(scalar(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename='${GEM_FILENAME}'`), "0");
    run(ROLLBACK());
  }
  exec(FLAGS.map((flag) => `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://event-decisions.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async (_to: unknown, init?: RequestInit) => {
    pushed.push(String(init?.body));
    return new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["meetups", "events", "plan", "trips", "compass", "hiddenGems", "admin"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use("/api", (await import("../../server/trips/readRoutes/tripProjections.js")).default);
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

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));
/** Runs `what` with a switch on or off, and leaves the switch as the database had it. */
async function switched(flag: string, on: boolean, what: () => Promise<void>): Promise<void> {
  const had = scalar(`SELECT enabled FROM feature_flags WHERE flag='${flag}'`);
  const set = (v: boolean) => { exec(`INSERT INTO feature_flags(flag, enabled) VALUES ('${flag}', ${v}) ON CONFLICT (flag) DO UPDATE SET enabled=${v}`); invalidateFlagsCache(); };
  try { set(on); await what(); } finally {
    if (had) set(had.startsWith("t")); else { exec(`DELETE FROM feature_flags WHERE flag='${flag}'`); invalidateFlagsCache(); }
  }
}
const inDays = (days: number, hour = 18) => { const d = new Date(Date.now() + days * 86400_000); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); };

function event(over: Row = {}) {
  const e = randomUUID(), host = person("dechost"), guest = person("decguest");
  const row: Row = { title: "Walk", state: "open", visibility: "public", starts_at: inDays(3), ends_at: inDays(3, 20), max_attendees: null, waitlist_enabled: true, chat_enabled: true, ...over };
  exec(`INSERT INTO events(id,host_id,${Object.keys(row).join(",")}) VALUES('${e}','${host}',${Object.values(row).map((v) => (v === null ? "NULL" : lit(String(v)))).join(",")});
    INSERT INTO event_roles(event_id,user_id,role) VALUES('${e}','${host}','host')`);
  const at = `/events/${e}`;
  return { e, host, guest, at,
    state: () => scalar(`SELECT state FROM events WHERE id='${e}'`),
    rsvp: (who: string, status: string) => call(who, "POST", `${at}/rsvp`, { status }),
    answer: (who: string) => scalar(`SELECT status FROM event_rsvps WHERE event_id='${e}' AND user_id='${who}'`),
    logged: (action: string) => count(`event_activity_log WHERE event_id='${e}' AND action='${action}'`),
    thread: () => scalar(`SELECT chat_thread_id FROM events WHERE id='${e}'`),
    inChat: (who: string) => count(`message_thread_members WHERE user_id='${who}' AND left_at IS NULL AND thread_id=(SELECT chat_thread_id FROM events WHERE id='${e}')`) === 1 };
}
/** A trip with its owner and two members who may change the plan. */
function trip() {
  const t = randomUUID(), owner = person("decowner"), b = person("decmember"), c = person("decmember");
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${t}','${owner}','Rome','Rome','planning');
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${owner}','owner','accepted'),('${t}','${b}','member','accepted'),('${t}','${c}','member','accepted') ON CONFLICT DO NOTHING`);
  return { t, owner, b, c, live: (source: string) => rows<{ id: string; creator_id: string }>(`SELECT id,creator_id FROM trip_plan_items WHERE trip_id='${t}' AND source_id='${source}' AND removed_at IS NULL ORDER BY created_at`),
    share: (source: string) => exec(`UPDATE trip_plan_items SET location_is_private=false WHERE trip_id='${t}' AND source_id='${source}' AND removed_at IS NULL`) };
}

/** The third way in which an event is called off. */
async function moderatorCancels(t: { e: string }): Promise<Answer> {
  const moderator = person("decmoderator");
  exec(`UPDATE profiles SET role='admin' WHERE id='${moderator}'`);
  return call(moderator, "PATCH", `/admin/events/${t.e}/moderate`, { action: "cancel" });
}

/** The items of a plan as this person gets them: the plan and the timeline say the same about each. */
async function inPlan(who: string, t: string): Promise<Row[]> {
  const plan = await call(who, "GET", `/trips/${t}/plan`), line = await call(who, "GET", `/trips/${t}/timeline`);
  assert.deepEqual([plan.status, line.status], [200, 200], `${got(plan)} ${got(line)}`);
  const said = (items: Row[]) => items.map((i) => [i.id, i.status, i.warnings, i.startsAt]).sort();
  assert.deepEqual(said([...line.body.days.flatMap((d: Row) => d.items), ...line.body.undated]), said(plan.body.items));
  return plan.body.items;
}

// ── What is added to the plan of a trip ──────────────────────────────────────

function plans(withMigration: boolean) {
  for (const on of [false, true]) {
    const way = on ? ", with the kernel" : ", without the kernel", ADDS = on ? /"trip_kernel_execute"/ : /INSERT INTO public\."trip_plan_items"/;
    const kernel = (what: () => Promise<void>) => () => switched("trip_kernel_enabled", on, what);

    it(`an event that was taken out of the plan can be added again, by the same person and by another${way}`, kernel(async () => {
      const a = trip(), t = event(), add = (who: string) => call(who, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
      const remove = (who: string, item: string) => call(who, "PATCH", `/trips/${a.t}/plan/items/${item}/remove`);
      const first = await add(a.b);
      assert.equal(first.status, 201, got(first));
      const same = await add(a.b);
      assert.deepEqual([same.status, same.body.planItemId, same.body.alreadyAdded], [200, first.body.planItemId, true], got(same));
      const out = await remove(a.b, first.body.planItemId);
      assert.ok(out.status < 300, got(out));
      assert.equal(a.live(t.e).length, 0);
      const again = await add(a.b);
      assert.equal(again.status, 201, got(again));
      assert.deepEqual(a.live(t.e).map((i) => i.id), [again.body.planItemId]);
      assert.ok((await remove(a.b, again.body.planItemId)).status < 300);
      const other = await add(a.owner);
      assert.equal(other.status, 201, got(other));
      assert.deepEqual(a.live(t.e).map((i) => i.creator_id), [a.owner]);
    }));
    it(`a double tap adds an event once, and both get the same item${way}`, kernel(async () => {
      const a = trip(), t = event(), add = () => call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
      const [late, first] = await during(ADDS, add, add);
      assert.equal(first.status, 201, got(first));
      assert.deepEqual([late.status, late.body.planItemId, late.body.alreadyAdded], [200, first.body.planItemId, true], got(late));
      assert.equal(a.live(t.e).length, 1);
    }));
    it(`a meetup and a place that are added twice at once are in the plan once, and the later one is told so${way}`, kernel(async () => {
      const a = trip(), m = randomUUID();
      exec(`INSERT INTO meetups(id,creator_id,title,status,trip_id) VALUES('${m}','${a.b}','Coffee','active','${a.t}')`);
      const place = randomUUID();
      exec(`INSERT INTO places(id,name,normalized_name,city,primary_category) VALUES('${place}','Trevi','trevi','Rome','landmark')`);
      for (const [source, path] of [[m, `/meetups/${m}/add-to-trip-plan`], [place, `/places/${place}/add-to-trip-plan`]] as const) {
        const add = () => call(a.b, "POST", path, { tripId: a.t });
        const [late, first] = await during(ADDS, add, add);
        assert.equal(first.status, 201, got(first));
        assert.deepEqual([late.status, late.body.error], [409, "duplicate"], got(late));
        assert.match(late.body.message, /already in your trip plan/);
        assert.equal(a.live(source).length, 1);
      }
    }));
    it(`a place and a gem that are added twice at once through the doors of the trip and of the gem are in the plan once, and the later one is told so${way}`, kernel(async () => {
      const a = trip(), gem = randomUUID(), own = randomUUID(), place = randomUUID(), start = "2027-03-02T10:00:00.000Z";
      exec(`INSERT INTO places(id,name,normalized_name,city,primary_category) VALUES('${place}','Trevi','trevi','Rome','landmark');
        INSERT INTO hidden_gems(id,name,category,city,submitted_by,status,sensitivity_level) VALUES('${gem}','Quiet square','other','Rome','${a.owner}','active','public'),('${own}','Quiet yard','other','Rome','${a.b}','active','reveal_after_acceptance')`);
      await switched("hidden_gems_enabled", true, async () => {
        for (const [source, path, body] of [[place, `/trips/${a.t}/plan/items`, { title: "Trevi", category: "activity", sourceType: "place", sourceId: place, startsAt: start }], [gem, `/hidden-gems/${gem}/plan`, { tripId: a.t }], [own, `/hidden-gems/${own}/plan`, { tripId: a.t }]] as const) {
          const add = () => call(a.b, "POST", path, body);
          const [late, first] = await during(ADDS, add, add);
          assert.equal(first.status, 201, `${path} ${got(first)}`);
          assert.deepEqual([late.status, late.body.error], [409, "duplicate"], `${path} ${got(late)}`);
          assert.equal(a.live(source).length, 1);
        }
      });
    }));
    it(`a suggestion of Compass that is confirmed twice at once is in the plan once, and both are told it is there${way}`, kernel(async () => {
      const a = trip(), conversation = randomUUID(), p = randomUUID();
      exec(`INSERT INTO compass_conversations(id,user_id) VALUES('${conversation}','${a.b}');
        INSERT INTO compass_conversation_messages(conversation_id,role,content,payload) VALUES('${conversation}','assistant','x',${lit(JSON.stringify({ pendingProposals: [{ proposalId: p, tripId: a.t, tripTitle: "Rome", placeId: null, title: "Gelato", category: "activity", dayDate: "2027-03-02", status: "pending_confirmation" }] }))})`);
      const confirm = () => call(a.b, "POST", `/compass/proposals/${p}/confirm`, { conversationId: conversation });
      const [late, first] = await during(ADDS, confirm, confirm);
      assert.equal(first.status, 201, got(first));
      assert.deepEqual([late.status, late.body.status, late.body.item?.id], [201, "confirmed", first.body.item.id], got(late));
      assert.equal(a.live(p).length, 1);
      assert.equal(count(`compass_conversation_messages WHERE conversation_id='${conversation}' AND content LIKE 'Added%'`), 1, "the chat says it once");
    }));
    if (withMigration) it(`an item that only its maker sees keeps nobody else from adding the same thing, also at the same moment${way}`, kernel(async () => {
      const a = trip(), t = event(), add = (who: string) => call(who, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
      const mine = await add(a.b), theirs = await add(a.c);
      assert.deepEqual([mine.status, theirs.status], [201, 201], got(theirs));
      assert.notEqual(theirs.body.planItemId, mine.body.planItemId);
      assert.doesNotMatch(JSON.stringify(theirs.body), new RegExp(mine.body.planItemId), "nothing names the item of the other");
      const t2 = event(), [late, first] = await during(ADDS, () => call(a.b, "POST", `${t2.at}/add-to-trip`, { tripId: a.t }), () => call(a.c, "POST", `${t2.at}/add-to-trip`, { tripId: a.t }));
      assert.deepEqual([late.status, first.status, a.live(t2.e).length], [201, 201, 2], got(late));
    }));
    it(`a meetup that was cancelled is not added to the plan any more${way}`, kernel(async () => {
      const a = trip(), made = () => { const m = randomUUID(); exec(`INSERT INTO meetups(id,creator_id,title,status,trip_id) VALUES('${m}','${a.b}','Coffee','active','${a.t}')`); return m; };
      const add = (m: string) => call(a.b, "POST", `/meetups/${m}/add-to-trip-plan`, { tripId: a.t }), cancel = (m: string) => call(a.b, "DELETE", `/meetups/${m}`);
      const m = made();
      assert.equal((await cancel(m)).status, 200);
      const refused = await add(m);
      assert.deepEqual([refused.status, a.live(m).length], [403, 0], got(refused));
      assert.match(refused.body.message, /cancelled/i);
    }));
    it(`an event that is called off shows as cancelled to whoever sees it in the plan, and is told to whoever put it there${way}`, kernel(async () => {
      for (const door of ["cancel", "delete", "moderator"] as const) {
        const a = trip(), t = event(), gone = person("decmember"), add = (who: string) => call(who, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
        exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${a.t}','${gone}','member','accepted')`);
        const all = [a.owner, a.b, a.c, t.guest, gone, t.host];
        exec(all.map((id) => `UPDATE profiles SET expo_push_token='ExponentPushToken[${id}]' WHERE id='${id}';`).join(""));
        // With 4480 each member has an own item; without it the first private one keeps the others out, so only one is added.
        const makers = withMigration ? [a.b, gone, a.c] : [a.b];
        for (const who of makers) assert.equal((await add(who)).status, 201);
        exec(`UPDATE trip_plan_items SET location_is_private=false WHERE trip_id='${a.t}' AND creator_id='${a.b}'; DELETE FROM trip_members WHERE trip_id='${a.t}' AND user_id='${gone}'`);
        for (const who of [t.guest, a.b]) assert.equal((await t.rsvp(who, "going")).status, 200);
        await settled();
        pushed.length = 0;
        const off = door === "cancel" ? await call(t.host, "POST", `${t.at}/cancel`, {}) : door === "delete" ? await call(t.host, "DELETE", t.at) : await moderatorCancels(t);
        assert.equal(off.status, 200, got(off));
        await settled();
        const heard = (who: string) => pushed.filter((p) => p.includes("event_cancelled") && p.includes(who)).length;
        assert.deepEqual([a.b, a.c, t.guest, a.owner, gone, t.host].map(heard), [1, withMigration ? 1 : 0, 1, 0, 0, 0], door);
        for (const who of [a.b, a.c, a.owner]) {
          const mine = makers.filter((id) => id === a.b || id === who).length;
          assert.equal((await inPlan(who, a.t)).filter((i) => i.warnings.includes("cancelled_source")).length, mine, "a private item of another member says nothing");
        }
      }
    }));
    it(`whoever the host shut out since then does not hear of a cancellation from their plan${way}`, kernel(async () => {
      // One trip for each person: without 4480 a private item of one member keeps the same event out of the plan of the others.
      const planned = async (t: ReturnType<typeof event>) => {
        const a = trip();
        exec(`UPDATE profiles SET expo_push_token='ExponentPushToken[${a.b}]' WHERE id='${a.b}'`);
        const added = await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
        assert.equal(added.status, 201, got(added));
        return a;
      };
      for (const cancels of [(t: ReturnType<typeof event>) => call(t.host, "POST", `${t.at}/cancel`, {}), moderatorCancels]) {
      const heardOf = async (t: ReturnType<typeof event>, people: string[]) => {
        await settled();
        pushed.length = 0;
        assert.equal((await cancels(t)).status, 200);
        await settled();
        return people.map((who) => pushed.filter((p) => p.includes("event_cancelled") && p.includes(who)).length);
      };
      const rename = async (t: ReturnType<typeof event>, title: string, more: Row = {}) => { const r = await call(t.host, "PATCH", t.at, { title, ...more }); assert.equal(r.status, 200, got(r)); };

      const open = event(), banned = await planned(open), stays = await planned(open);
      assert.equal((await open.rsvp(banned.b, "going")).status, 200);
      const ban = await call(open.host, "POST", `${open.at}/roles`, { userId: banned.b, role: "banned" });
      assert.deepEqual([ban.status, open.answer(banned.b)], [200, null], got(ban));
      await rename(open, "Dinner at Annas flat");
      assert.deepEqual(await heardOf(open, [banned.b, stays.b]), [0, 1]);
      assert.deepEqual((await inPlan(banned.b, banned.t)).map((i) => [i.title, i.warnings.includes("cancelled_source")]), [["Walk", true]], "their own plan still says that it is off");

      const friends = event(), stranger = await planned(friends), friend = await planned(friends), answered = await planned(friends);
      assert.equal((await friends.rsvp(answered.b, "maybe")).status, 200);
      const [low, high] = [friends.host, friend.b].sort();
      exec(`INSERT INTO user_friendships(user_a,user_b) VALUES('${low}','${high}')`);
      await rename(friends, "Dinner at Annas flat", { visibility: "friends_only" });
      assert.equal((await call(stranger.b, "GET", friends.at)).body.locked, true);
      assert.deepEqual(await heardOf(friends, [stranger.b, friend.b, answered.b]), [0, 1, 1]);

      const older = event(), young = await planned(older), old = await planned(older);
      exec(`UPDATE profiles SET date_of_birth='1950-01-01' WHERE id='${old.b}'; UPDATE events SET age_min=60 WHERE id='${older.e}'`);
      assert.equal((await call(young.b, "GET", older.at)).status, 404);
      assert.deepEqual(await heardOf(older, [young.b, old.b]), [0, 1]);
      }
    }));
    it(`a host who has the event in a plan of their own hears that a moderator cancelled it${way}`, kernel(async () => {
      const a = trip(), t = event();
      exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${a.t}','${t.host}','member','accepted'); UPDATE profiles SET expo_push_token='ExponentPushToken[${t.host}]' WHERE id='${t.host}'`);
      assert.equal((await call(t.host, "POST", `${t.at}/add-to-trip`, { tripId: a.t })).status, 201);
      await settled();
      pushed.length = 0;
      assert.equal((await moderatorCancels(t)).status, 200);
      await settled();
      assert.equal(pushed.filter((p) => p.includes("event_cancelled") && p.includes(t.host)).length, 1);
    }));
    it(`a host who cancels an event that is in a plan of their own is not told of it, and whoever else planned it is${way}`, kernel(async () => {
      const a = trip(), own = trip(), t = event(), add = (who: string, to: string) => call(who, "POST", `${t.at}/add-to-trip`, { tripId: to });
      exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${own.t}','${t.host}','member','accepted'); UPDATE profiles SET expo_push_token='ExponentPushToken['||id||']' WHERE id IN ('${t.host}','${a.b}')`);
      for (const added of [await add(t.host, own.t), await add(a.b, a.t)]) assert.equal(added.status, 201, got(added));
      await settled();
      pushed.length = 0;
      const off = await call(t.host, "POST", `${t.at}/cancel`, {});
      assert.equal(off.status, 200, got(off));
      await settled();
      assert.deepEqual([t.host, a.b].map((who) => pushed.filter((p) => p.includes("event_cancelled") && p.includes(who)).length), [0, 1]);
    }));
    it(`a host who postponed the event in a plan of their own is not told its old hour as the new one${way}`, kernel(async () => {
      const a = trip(), t = event();
      exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${a.t}','${t.host}','member','accepted')`);
      const added = await call(t.host, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
      assert.equal(added.status, 201, got(added));
      const shown = async () => { const i = (await inPlan(t.host, a.t)).find((row) => row.id === added.body.planItemId)!; return [i.status, i.movedTo]; };
      assert.deepEqual(await shown(), ["tentative", undefined]);
      assert.equal((await call(t.host, "POST", `${t.at}/postpone`, {})).status, 200);
      assert.equal((await call(t.host, "GET", t.at)).status, 200, "the host can still open it");
      assert.deepEqual(await shown(), ["moved", null]);
    }));
    it(`the sign of a moved event stays as long as the item has an hour that the event left, whatever else changes on it${way}`, kernel(async () => {
      const a = trip(), t = event(), added = await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t }), item = added.body.planItemId as string;
      assert.equal(added.status, 201, got(added));
      const status = async () => (await inPlan(a.b, a.t)).find((i) => i.id === item)!.status;
      const change = async (body: Row) => { const r = await call(a.b, "PATCH", `/trips/${a.t}/plan/items/${item}`, body); assert.equal(r.status, 200, got(r)); assert.equal(r.body.status, await status(), "the answer says what the plan says"); };
      const reorder = async () => { const r = await call(a.owner, "POST", `/trips/${a.t}/plan/items/${item}/reorder`, { sortOrder: 7 }); assert.equal(r.status, 200, got(r)); };
      const move = async (days: number) => { const r = await call(t.host, "PATCH", t.at, { startsAt: inDays(days), endsAt: inDays(days, 20) }); assert.equal(r.status, 200, got(r)); };
      await change({ status: "confirmed" });
      await reorder();
      assert.equal(await status(), "confirmed");
      await move(5);
      assert.equal(await status(), "moved");
      await reorder();
      assert.equal(await status(), "moved", "the organizer changed the order");
      await change({ notes: "Bring water" });
      assert.equal(await status(), "moved", "a note was added");
      await change({ status: "confirmed" });
      assert.equal(await status(), "moved", "a confirmation does not make the old hour right");
      await change({ status: "confirmed", startsAt: inDays(3), endsAt: inDays(3, 20), notes: null });
      assert.equal(await status(), "moved", "nor when the old hour is sent with it");
      await move(6);
      assert.equal(await status(), "moved", "the event was moved once more");
      assert.equal(scalar(`SELECT starts_at='${inDays(3)}' FROM trip_plan_items WHERE id='${item}'`), "t", "nobody changed the hour in the plan");
      // The new hour ends it, and the next move brings it back. An hour of their own ends it too.
      // (With the kernel a confirmed item that gets another hour has to be confirmed again.)
      const take = async (days: number, from = 18, to = 20) => { await change({ startsAt: inDays(days, from), endsAt: inDays(days, to) }); await change({ status: "confirmed" }); };
      await take(6);
      assert.equal(await status(), "confirmed");
      await move(7);
      assert.equal(await status(), "moved");
      await take(7, 9, 10);
      assert.equal(await status(), "confirmed");
      await move(8);
      assert.equal(await status(), "confirmed", "the event never had that hour");
      // Back where the plan has it: nothing is wrong with it any more.
      await take(8);
      await move(9);
      assert.equal(await status(), "moved");
      await move(8);
      assert.equal(await status(), "confirmed");
    }));
    it(`whoever may open a moved event is told its hour now beside the item, and nobody else${way}`, kernel(async () => {
      const a = trip(), t = event(), added = await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t }), item = added.body.planItemId as string;
      assert.equal(added.status, 201, got(added));
      a.share(t.e);
      const edit = async (body: Row) => { const r = await call(t.host, "PATCH", t.at, body); assert.equal(r.status, 200, got(r)); };
      const hour = async (who: string) => { const i = (await inPlan(who, a.t)).find((row) => row.id === item)!; return [i.status, i.movedTo ? [i.movedTo.startsAt, i.movedTo.endsAt].map((at: string) => new Date(at).toISOString()) : null]; };
      const change = async (body: Row) => (await call(a.b, "PATCH", `/trips/${a.t}/plan/items/${item}`, body)).body;
      assert.deepEqual([await hour(a.b), (await inPlan(a.b, a.t)).some((i) => "movedTo" in i)], [["tentative", null], false]);
      await edit({ startsAt: inDays(5), endsAt: inDays(5, 20) });
      let now = [inDays(5), inDays(5, 20)];
      assert.deepEqual([await hour(a.b), await hour(a.c)], [["moved", now], ["moved", now]]);
      const answer = await change({ status: "confirmed" });
      assert.deepEqual([answer.status, new Date(answer.movedTo?.startsAt).toISOString()], ["moved", inDays(5)]);
      // Somebody takes the new hour and has not confirmed it when the event is moved again.
      await change({ startsAt: inDays(5), endsAt: inDays(5, 20) });
      now = [inDays(6), inDays(6, 20)];
      await edit({ startsAt: now[0], endsAt: now[1] });
      assert.deepEqual(await hour(a.b), ["moved", now]);
      // The host closes the event to one of them, and then to everybody who is not a friend.
      assert.equal((await call(t.host, "POST", `${t.at}/roles`, { userId: a.c, role: "banned" })).status, 200);
      assert.deepEqual([await hour(a.b), await hour(a.c)], [["moved", now], ["moved", null]]);
      await edit({ visibility: "friends_only" });
      assert.deepEqual(await hour(a.b), ["moved", null]);
      assert.equal((await change({ notes: "Bring water" })).movedTo, null, "said, so that the app does not ask for a confirmation");
      await edit({ visibility: "public" });
      // Postponed: there is no hour to tell.
      assert.equal((await call(t.host, "POST", `${t.at}/postpone`, {})).status, 200);
      assert.deepEqual(await hour(a.b), ["moved", null]);
      await change({ status: "confirmed" });
      assert.deepEqual(await hour(a.b), ["moved", null], "it does not take place at that hour, confirmed or not");
    }));
    it(`the new hour as the app sends it ends the sign, of an event and of one that is stored as a meetup${way}`, kernel(async () => {
      const a = trip(), t = event(), other = event();
      const inRome = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Rome" }).replace(" ", "T"), hour = inRome(inDays(5));
      const items = [(await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t })).body.planItemId, (await call(a.b, "POST", `/trips/${a.t}/plan/items`, { title: "Walk", category: "activity", sourceType: "meetup", sourceId: other.e, dayDate: inRome(inDays(3)).slice(0, 10), startsAt: inRome(inDays(3)) })).body.id];
      for (const e of [t, other]) assert.equal((await call(e.host, "PATCH", e.at, { startsAt: inDays(5), endsAt: inDays(5, 23) })).status, 200);
      const shown = async () => { const all = await inPlan(a.b, a.t); return items.map((id) => { const i = all.find((row) => row.id === id)!; return [i.status, "movedTo" in i, i.effectiveDay]; }); };
      assert.deepEqual((await shown()).map((i) => i.slice(0, 2)), [["moved", true], ["moved", true]]);
      const took = await Promise.all([{ readIn: "Europe/Rome", endsAt: inDays(5, 23) }, {}].map((more, n) => call(a.b, "PATCH", `/trips/${a.t}/plan/items/${items[n]}`, { dayDate: hour.slice(0, 10), startsAt: hour, ...more })));
      assert.deepEqual(took.map((r) => r.status), [200, 200], took.map(got).join(" "));
      assert.deepEqual(await shown(), [["tentative", false, hour.slice(0, 10)], ["tentative", false, hour.slice(0, 10)]]);
      assert.equal(scalar(`SELECT starts_at='${inDays(5)}' AND ends_at='${inDays(5, 23)}' FROM trip_plan_items WHERE id='${items[0]}'`), "t");
    }));
    it(`an item keeps the sign that its event or meetup was called off when somebody changes it${way}`, kernel(async () => {
      const a = trip(), t = event(), m = randomUUID();
      exec(`INSERT INTO meetups(id,creator_id,title,status,trip_id) VALUES('${m}','${a.b}','Coffee','active','${a.t}')`);
      const items = [(await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t })).body.planItemId, (await call(a.b, "POST", `/meetups/${m}/add-to-trip-plan`, { tripId: a.t })).body.id];
      const change = async (item: string) => { const r = await call(a.b, "PATCH", `/trips/${a.t}/plan/items/${item}`, { notes: randomUUID() }); assert.equal(r.status, 200, got(r)); return r.body.warnings; };
      for (const item of items) assert.deepEqual(await change(item), []);
      assert.equal((await call(t.host, "POST", `${t.at}/cancel`, {})).status, 200);
      assert.equal((await call(a.b, "DELETE", `/meetups/${m}`)).status, 200);
      for (const item of items) assert.deepEqual(await change(item), ["cancelled_source"]);
    }));
    it(`an event that the app added under the name of a meetup is treated as the event it is${way}`, kernel(async () => {
      const a = trip(), t = event();
      exec(`UPDATE profiles SET expo_push_token='ExponentPushToken['||id||']' WHERE id IN ('${a.b}','${a.c}')`);
      // What the brief on the trip page sends: no hour, and the id of the event.
      const add = (who: string, source: string) => call(who, "POST", `/trips/${a.t}/plan/items`, { title: "Walk", category: "activity", sourceType: "meetup", sourceId: source });
      const added = await add(a.b, t.e), item = added.body.id as string;
      assert.equal(added.status, 201, got(added));
      const shown = async (who = a.b) => { const i = (await inPlan(who, a.t)).find((row) => row.id === item)!; return [i.status, i.warnings.includes("cancelled_source")]; };
      const change = async (body: Row) => { const r = await call(a.b, "PATCH", `/trips/${a.t}/plan/items/${item}`, body); assert.equal(r.status, 200, got(r)); };
      const move = async (days: number) => { const r = await call(t.host, "PATCH", t.at, { startsAt: inDays(days), endsAt: inDays(days, 20) }); assert.equal(r.status, 200, got(r)); };
      assert.deepEqual(await shown(), ["tentative", false]);
      await move(5);
      assert.deepEqual([await shown(), await shown(a.c)], [["moved", false], ["moved", false]]);
      assert.equal((await call(a.owner, "POST", `/trips/${a.t}/plan/items/${item}/reorder`, { sortOrder: 7 })).status, 200);
      assert.deepEqual(await shown(), ["moved", false]);
      await change({ status: "confirmed" });
      assert.deepEqual(await shown(), ["confirmed", false]);
      await move(6);
      assert.deepEqual(await shown(), ["moved", false]);
      await move(5);
      assert.deepEqual(await shown(), ["confirmed", false], "it is back at the hour it was confirmed with");
      // An hour typed for it is on the clock of the trip. When it is the event's, the next move leaves it behind; another one is their own.
      const inRome = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Rome" }).replace(" ", "T");
      await change({ status: "tentative", dayDate: inRome(inDays(5)).slice(0, 10), startsAt: `${inRome(inDays(5))}Z` });
      assert.deepEqual(await shown(), ["tentative", false]);
      await move(6);
      assert.deepEqual(await shown(), ["moved", false]);
      await change({ status: "confirmed" });
      assert.deepEqual(await shown(), ["moved", false], "it has an hour now, and the event left it");
      await change({ status: "tentative" });
      await change({ startsAt: `${inRome(inDays(5, 9))}Z` });
      assert.deepEqual(await shown(), ["tentative", false]);
      // Of an event that was added after its last move there is nothing to say.
      const late = event();
      assert.equal((await call(late.host, "PATCH", late.at, { startsAt: inDays(4), endsAt: inDays(4, 20) })).status, 200);
      const second = await add(a.b, late.e);
      assert.equal(second.status, 201, got(second));
      assert.equal((await inPlan(a.b, a.t)).find((i) => i.id === second.body.id)!.status, "tentative");
      await settled();
      pushed.length = 0;
      assert.equal((await call(t.host, "POST", `${t.at}/cancel`, {})).status, 200);
      await settled();
      assert.deepEqual([a.b, a.c].map((who) => pushed.filter((p) => p.includes("event_cancelled") && p.includes(who)).length), [1, 0]);
      assert.deepEqual([await shown(), await shown(a.owner)], [["tentative", true], ["tentative", true]]);
    }));
    it(`an event that was moved or postponed shows as moved until the plan has its new hour${way}`, kernel(async () => {
      const a = trip(), t = event(), other = event(), change = (item: string, body: Row) => call(a.b, "PATCH", `/trips/${a.t}/plan/items/${item}`, body);
      const added = await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t }), item = added.body.planItemId as string;
      assert.equal(added.status, 201, got(added));
      const shown = async (who = a.b, id = item) => (await inPlan(who, a.t)).find((i) => i.id === id)!;
      const before = await shown(), stored = () => scalar(`SELECT concat_ws(' ',starts_at,ends_at,status) FROM trip_plan_items WHERE id='${item}'`);
      assert.equal(before.status, "tentative");
      const had = stored(), move = (startsAt: string) => call(t.host, "PATCH", t.at, { startsAt, endsAt: inDays(6, 23) });
      assert.equal((await move(inDays(5))).status, 200);
      const moved = await shown();
      assert.deepEqual([moved.status, moved.startsAt, stored()], ["moved", before.startsAt, had], "the hour in the plan is the person's own to change");
      // A new title is a change of the item too, and says nothing about its hour. Neither does confirming the old one.
      assert.equal((await change(item, { title: "Our walk" })).status, 200);
      assert.equal((await shown()).status, "moved");
      assert.equal((await change(item, { status: "confirmed" })).status, 200);
      assert.equal((await shown()).status, "moved");
      assert.equal((await change(item, { startsAt: inDays(5), endsAt: inDays(5, 20) })).status, 200);
      assert.equal((await shown()).status, stored()!.split(" ").at(-1), "with the kernel the item itself says that its new hour is not confirmed yet");
      assert.equal((await change(item, { status: "confirmed" })).status, 200);
      assert.equal((await shown()).status, "confirmed");
      // An hour that the person chose is not the event's: an edit that leaves the start alone, and one that moves it, do not call it moved.
      const second = await call(a.b, "POST", `${other.at}/add-to-trip`, { tripId: a.t }), own = second.body.planItemId as string;
      assert.equal((await change(own, { startsAt: inDays(3, 19), endsAt: inDays(3, 21) })).status, 200);
      assert.equal((await call(other.host, "PATCH", other.at, { title: "Long walk" })).status, 200);
      assert.equal((await shown(a.b, own)).status, "tentative");
      // Postponed: it does not take place at that hour, and there is no other one yet.
      assert.equal((await call(other.host, "POST", `${other.at}/postpone`, {})).status, 200);
      assert.equal((await shown(a.b, own)).status, "moved");
      // The others are told only what they may see.
      assert.equal((await shown(a.owner, own)).status, "tentative");
    }));
    it(`a plan whose events cannot be read says so, and is not shown as if all of them took place${way}`, kernel(async () => {
      const a = trip(), t = event();
      assert.equal((await call(a.b, "POST", `${t.at}/add-to-trip`, { tripId: a.t })).status, 201);
      for (const table of ["events", "event_activity_log"]) {
        exec(`UPDATE events SET starts_at=starts_at+interval '1 hour' WHERE id='${t.e}'; UPDATE trip_plan_items SET updated_at=now()+interval '1 second' WHERE trip_id='${a.t}'; ALTER TABLE ${table} RENAME TO dec_away`);
        try {
          const plan = await call(a.b, "GET", `/trips/${a.t}/plan`), line = await call(a.b, "GET", `/trips/${a.t}/timeline`);
          assert.deepEqual([plan.status, plan.body.items.length, plan.body.incomplete, line.status], [200, 1, true, 503], `${got(plan)} ${got(line)}`);
        } finally { exec(`ALTER TABLE dec_away RENAME TO ${table}`); }
      }
      // The same when nobody can say whether an item without an hour was confirmed after the move.
      const other = event(), added = await call(a.b, "POST", `/trips/${a.t}/plan/items`, { title: "Walk", category: "activity", sourceType: "meetup", sourceId: other.e });
      assert.equal(added.status, 201, got(added));
      assert.equal((await call(a.b, "PATCH", `/trips/${a.t}/plan/items/${added.body.id}`, { status: "confirmed" })).status, 200);
      assert.equal((await call(other.host, "PATCH", other.at, { startsAt: inDays(5), endsAt: inDays(5, 20) })).status, 200);
      for (const table of ["trip_events", "trip_activity_log"]) {
        exec(`ALTER TABLE ${table} RENAME TO dec_away`);
        try {
          const plan = await call(a.b, "GET", `/trips/${a.t}/plan`), line = await call(a.b, "GET", `/trips/${a.t}/timeline`);
          assert.deepEqual([plan.status, plan.body.incomplete, line.status], [200, true, 503], `${got(plan)} ${got(line)}`);
        } finally { exec(`ALTER TABLE dec_away RENAME TO ${table}`); }
      }
    }));
    if (withMigration) it(`a hidden gem that one member added is added by another too, and by the person who found it${way}`, kernel(async () => {
      const a = trip(), gem = randomUUID(), other = randomUUID();
      exec(`INSERT INTO hidden_gems(id,name,category,city,submitted_by,status,sensitivity_level) VALUES('${gem}','Quiet square','other','Rome','${a.owner}','active','public'),('${other}','Quiet yard','other','Rome','${a.owner}','active','public')`);
      await switched("hidden_gems_enabled", true, async () => {
        const add = (who: string, id = gem) => call(who, "POST", `/hidden-gems/${id}/plan`, { tripId: a.t });
        const told: Answer[] = [];
        for (const who of [a.b, a.c, a.owner]) told.push(await add(who));
        assert.deepEqual(told.map((r) => r.status), [201, 201, 201], told.map(got).join(" "));
        assert.deepEqual(a.live(gem).map((i) => i.creator_id), [a.b, a.c, a.owner]);
        for (const who of [a.b, a.owner]) { const again = await add(who); assert.deepEqual([again.status, again.body.error], [409, "duplicate"], got(again)); }
        const [late, first] = await during(ADDS, () => add(a.b, other), () => add(a.c, other));
        assert.deepEqual([late.status, first.status, a.live(other).length], [201, 201, 2], got(late));
        // What the whole trip sees is still added by nobody a second time.
        const shown = randomUUID();
        exec(`INSERT INTO hidden_gems(id,name,category,city,submitted_by,status,sensitivity_level) VALUES('${shown}','Quiet park','other','Rome','${a.owner}','active','public')`);
        assert.equal((await add(a.b, shown)).status, 201);
        a.share(shown);
        const refused = await add(a.c, shown);
        assert.deepEqual([refused.status, refused.body.error, a.live(shown).length], [409, "duplicate", 1], got(refused));
      });
    }));
    it(`an item that the whole trip sees is added by nobody a second time, also at the same moment${way}`, kernel(async () => {
      const a = trip(), t = event(), add = (who: string) => call(who, "POST", `${t.at}/add-to-trip`, { tripId: a.t });
      const [late, first] = await during(ADDS, () => add(a.b), async () => { const r = await add(a.c); a.share(t.e); return r; });
      assert.equal(first.status, 201, got(first));
      assert.deepEqual([late.status, late.body.planItemId, late.body.alreadyAdded], [200, first.body.planItemId, true], got(late));
      assert.equal(a.live(t.e).length, 1);
    }));
  }
}

// ── The start of an event ────────────────────────────────────────────────────

function starts() {
  it("the start pass leaves an event alone that the host moved to a later day in the meantime", () => switched("event_start_transition_enabled", true, async () => {
    const t = event({ starts_at: new Date(Date.now() - 60_000).toISOString(), ends_at: null });
    const [, moved] = await during(/UPDATE public\."events"/, () => runEventStartPass(bridge.client), () => call(t.host, "PATCH", t.at, { startsAt: inDays(5) }));
    assert.equal(moved.status, 200, got(moved));
    assert.equal(t.state(), "open");
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
  }));
  it("an event that has begun is not moved to a later day by an edit, and its host is told to postpone it", async () => {
    const t = event({ state: "started", starts_at: new Date(Date.now() - 60_000).toISOString(), ends_at: null });
    const before = scalar(`SELECT starts_at FROM events WHERE id='${t.e}'`), moved = await call(t.host, "PATCH", t.at, { startsAt: inDays(5), title: "Later walk" });
    assert.deepEqual([moved.status, moved.body.error], [409, "invalid_state_transition"], got(moved));
    assert.match(moved.body.message, /[Pp]ostpone/);
    assert.deepEqual([scalar(`SELECT starts_at FROM events WHERE id='${t.e}'`), scalar(`SELECT title FROM events WHERE id='${t.e}'`)], [before, "Walk"], "nothing of the edit was stored");
    assert.equal((await call(t.host, "PATCH", t.at, { title: "Long walk" })).status, 200, "its words can be corrected");
    // It begins while the edit is under way.
    const t2 = event({ starts_at: new Date(Date.now() - 60_000).toISOString(), ends_at: null });
    const [late] = await during(/UPDATE public\."events"/, () => call(t2.host, "PATCH", t2.at, { startsAt: inDays(5) }), async () => exec(`UPDATE events SET state='started' WHERE id='${t2.e}'`));
    assert.equal(late.status, 409, got(late));
    assert.equal(scalar(`SELECT starts_at<now() FROM events WHERE id='${t2.e}'`), "t");
  });
  it("completing an event again gives the same answer and rewards nobody twice", async () => {
    const t = event({ state: "started", starts_at: new Date(Date.now() - 3600_000).toISOString(), ends_at: null }), complete = () => call(t.host, "POST", `${t.at}/complete`);
    const first = await complete();
    await settled();
    const events = () => count(`trust_events WHERE user_id='${t.host}'`), had = events(), again = await complete();
    await settled();
    assert.deepEqual([first.status, again.status, again.body], [200, 200, first.body], got(again));
    assert.deepEqual([t.state(), t.logged("completed"), events()], ["completed", 1, had]);
    const t2 = event({ state: "started" }), twice = () => call(t2.host, "POST", `${t2.at}/complete`);
    const [late, one] = await during(/UPDATE public\."events"/, twice, twice);
    assert.deepEqual([one.status, late.status, t2.logged("completed")], [200, 200, 1], got(late));
    assert.equal((await call(event().host, "POST", `${event().at}/complete`)).status >= 400, true);
  });
  it("somebody with an answer may still say that they cannot come after the start, and nobody gets a new seat", async () => {
    const t = event();
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    exec(`UPDATE events SET state='started',starts_at=now()-interval '1 minute' WHERE id='${t.e}'`);
    const cannot = await t.rsvp(t.guest, "cant_go");
    assert.deepEqual([cannot.status, cannot.body.status, t.answer(t.guest)], [200, "cant_go", "cant_go"], got(cannot));
    const late = person("declate"), tried = await t.rsvp(late, "going");
    assert.deepEqual([tried.status, t.answer(late)], [403, null], got(tried));
    assert.match(tried.body.message, /already started/);
    assert.equal((await t.rsvp(late, "cant_go")).status, 403, "without an answer there is nothing to change");
  });
}

// ── Making an event ──────────────────────────────────────────────────────────

const INSERTS = /INSERT INTO public\."events"/;
function making() {
  const draft = (host: string, data: Row) => { const d = randomUUID(); exec(`INSERT INTO event_drafts(id,host_id,data) VALUES('${d}','${host}',${lit(JSON.stringify(data))})`); return d; };
  const words = () => ({ title: "Dinner", startsAt: inDays(4), endsAt: inDays(4, 21), locationName: `Bar ${randomUUID().slice(0, 8)}`, visibility: "public" });
  const of = (host: string) => rows<Row>(`SELECT id,state::text,title FROM events WHERE host_id='${host}' ORDER BY created_at`);
  it("a draft that is published twice becomes one event, and both are told which", async () => {
    const host = person("dechost"), form = words(), d = draft(host, form), publish = () => call(host, "POST", `/events/drafts/${d}/publish`, {});
    const [late, first] = await during(INSERTS, publish, publish), after = await publish();
    for (const r of [first, late, after]) assert.deepEqual([r.status, r.body.id], [201, first.body.id], got(r));
    assert.equal(of(host).length, 1);
    assert.equal(count(`event_drafts WHERE id='${d}'`), 0);
    const other = await call(person("decother"), "POST", `/events/drafts/${d}/publish`, {});
    assert.deepEqual([other.status, other.body.error], [404, "not_found"], got(other));
    // The draft could not be removed the first time.
    exec(`INSERT INTO event_drafts(id,host_id,data) VALUES('${d}','${host}',${lit(JSON.stringify(form))})`);
    assert.deepEqual([(await publish()).body.id, of(host).length, count(`event_drafts WHERE id='${d}'`)], [first.body.id, 1, 0]);
  });
  it("a draft that is published again with other settings is not answered as if they were stored, and what the host wrote stays", async () => {
    const host = person("dechost"), form: Row = { ...words(), description: "Bring a coat", chatEnabled: true, waitlistEnabled: true, showHeaderPublicly: true, rsvpOptions: ["going", "maybe"], trustScoreMin: 33.333, locationLat: 41.90278123456, locationLng: 12.49636, publishNow: true };
    const d = draft(host, form), publish = (body: Row) => call(host, "POST", `/events/drafts/${d}/publish`, body), stored = () => scalar(`SELECT to_jsonb(e)-'updated_at' FROM events e WHERE host_id='${host}'`);
    const first = await publish(form), had = stored(), again = await publish(form);
    assert.deepEqual([first.status, again.status, again.body.id], [201, 201, first.body.id], got(again));
    assert.equal((await publish({})).body.id, first.body.id, "who names no settings asks for none");
    const { description: _taken, ...without } = form;
    const others: Row[] = [{ ...form, visibility: "invite_only" }, { visibility: "invite_only" }, { ...form, title: "Supper", startsAt: inDays(5), endsAt: inDays(5, 21) }, { ...form, maxAttendees: 5 }, { ...form, ageMin: 21 }, { ...form, verifiedOnly: true }, { ...form, safetyNotes: "Meet at the door" }, { ...form, city: "Porto" }, { ...form, chatEnabled: false }, { ...form, rsvpOptions: ["going"] }, without];
    const differs = async (body: Row) => {
      const r = await publish(body);
      assert.deepEqual([r.status, r.body.error, stored()], [409, "conflict", had], `${JSON.stringify(body)} ${got(r)}`);
      assert.match(r.body.message, /already published/);
      assert.doesNotMatch(r.body.message, /not.?found|no longer|unavailable|does not exist/i, "the app would make a second event");
    };
    for (const body of others) await differs(body);
    // The draft could not be removed, and the host changed it since.
    exec(`INSERT INTO event_drafts(id,host_id,data) VALUES('${d}','${host}',${lit(JSON.stringify({ ...form, visibility: "invite_only" }))})`);
    await differs({});
    assert.equal(count(`event_drafts WHERE id='${d}'`), 1, "the newer wishes are kept");
    // The other settings are sent at the same moment.
    const d2 = draft(host, { ...words(), startsAt: inDays(6), endsAt: inDays(6, 21) }), at2 = `/events/drafts/${d2}/publish`;
    const [late, won] = await during(INSERTS, () => call(host, "POST", at2, { visibility: "invite_only" }), () => call(host, "POST", at2, {}));
    assert.deepEqual([won.status, won.body.visibility, late.status, late.body.error], [201, "public", 409, "conflict"], got(late));
    assert.equal(of(host).length, 2);
  });
  it("a draft whose event was cancelled can become an event again, and one that was postponed is not called published", async () => {
    const host = person("dechost"), form = words(), d = draft(host, form), publish = () => call(host, "POST", `/events/drafts/${d}/publish`, form), first = await publish();
    assert.equal((await call(host, "POST", `/events/${first.body.id}/postpone`, {})).status, 200);
    const later = await publish();
    assert.deepEqual([later.status, later.body.error], [409, "conflict"], got(later));
    assert.match(later.body.message, /postponed/);
    assert.equal((await call(host, "POST", `/events/${first.body.id}/cancel`, {})).status, 200);
    const gone = await publish();
    assert.deepEqual([gone.status, gone.body.error], [404, "not_found"], got(gone));
    exec(`INSERT INTO event_drafts(id,host_id,data) VALUES('${d}','${host}',${lit(JSON.stringify(form))})`);
    const next = await publish(), same = await publish();
    assert.deepEqual([next.status, next.body.state, same.body.id], [201, "open", next.body.id], got(next));
    assert.notEqual(next.body.id, first.body.id);
    assert.deepEqual(of(host).map((e) => e.state), ["cancelled", "open"]);
  });
  it("the cover of a private event stays hidden when the host chose that in the draft", async () => {
    const host = person("dechost"), d = draft(host, { ...words(), visibility: "invite_only", showHeaderPublicly: false }), made = await call(host, "POST", `/events/drafts/${d}/publish`, {});
    assert.equal(made.status, 201, got(made));
    assert.equal(scalar(`SELECT show_header_publicly FROM events WHERE id='${made.body.id}'`), "f");
  });
  it("an event that is made twice with the same words is one event, and both are told which", async () => {
    for (const body of [words(), { ...words(), locationName: undefined }]) {
      const host = person("dechost"), make = (over: Row = {}) => call(host, "POST", "/events", { ...body, ...over, publishNow: true });
      const [late, first] = await during(INSERTS, make, make), after = await make();
      for (const r of [first, late, after]) assert.deepEqual([r.status, r.body.id], [201, first.body.id], got(r));
      assert.equal(of(host).length, 1);
      assert.equal(count(`event_roles WHERE event_id='${first.body.id}' AND role='host'`), 1);
    }
  });
  it("a stranger cannot work out the id of a private event, of the next event of a draft, or of something on the programme", async () => {
    const stranger = person("decstranger"), seconds = Array.from({ length: 25 }, (_, n) => String(n));
    for (const visibility of ["friends_only", "invite_only"]) {
      const host = person("dechost"), body = { ...words(), visibility }, made = await call(host, "POST", "/events", { ...body, publishNow: true });
      assert.equal(made.status, 201, got(made));
      const guesses = seconds.map((n) => onceId("event", host, String(Date.parse(body.startsAt)), body.locationName.toLowerCase(), n));
      assert.ok(!guesses.includes(made.body.id), "its id follows from host, place and hour");
      for (const guess of guesses.slice(0, 2)) for (const [method, path] of [["GET", ""], ["POST", "/join"]]) assert.equal((await call(stranger, method!, `/events/${guess}${path}`)).status, 404);
    }
    // Whatever the rule is: the same server finds the same id again, and another secret gives another one.
    const host = person("dechost"), t = event(), dinner = words(), nowhere = { ...words(), locationName: undefined }, d = draft(host, dinner);
    const gone = (id: string) => exec(`DELETE FROM events WHERE id='${id}'`);
    const first = await call(host, "POST", `/events/drafts/${d}/publish`, {});
    assert.equal((await call(host, "POST", `/events/${first.body.id}/cancel`, {})).status, 200);
    const leftOver = () => exec(`INSERT INTO event_drafts(id,host_id,data) VALUES('${d}','${host}',${lit(JSON.stringify(dinner))}) ON CONFLICT DO NOTHING`);
    const ways: Record<string, () => Promise<string>> = {
      "with a place": async () => { const made = await call(host, "POST", "/events", { ...dinner, startsAt: inDays(5), endsAt: inDays(5, 21), publishNow: true }); assert.equal(made.status, 201, got(made)); gone(made.body.id); return made.body.id; },
      "without a place": async () => { const made = await call(host, "POST", "/events", { ...nowhere, publishNow: true }); assert.equal(made.status, 201, got(made)); gone(made.body.id); return made.body.id; },
      "the next one of a draft": async () => { leftOver(); const made = await call(host, "POST", `/events/drafts/${d}/publish`, {}); assert.equal(made.status, 201, got(made)); gone(made.body.id); return made.body.id; },
      "on the programme": async () => { const made = await call(t.host, "POST", `${t.at}/agenda-items`, { title: "Drinks" }); assert.equal(made.status, 201, got(made)); exec(`DELETE FROM event_agenda_items WHERE id='${made.body.id}'`); return made.body.id; },
    };
    const had = process.env.SESSION_SECRET!;
    for (const [what, make] of Object.entries(ways)) try {
      const id = await make();
      assert.equal(await make(), id, what);
      process.env.SESSION_SECRET = "another-secret-for-this-case";
      assert.notEqual(await make(), id, `${what}: the id does not hang on the secret`);
      delete process.env.SESSION_SECRET;
      assert.notEqual(await make(), await make(), `${what}: without a secret it is left to chance`);
    } finally { process.env.SESSION_SECRET = had; }
  });
  it("an event that differs in anything the host chose is never answered with the other one", async () => {
    const a = trip(), others: Row[] = [{ ageMin: 21 }, { ageMax: 60 }, { verifiedOnly: true }, { trustScoreMin: 33.333 }, { tripId: a.t }, { city: "Porto" }, { country: "Portugal" }, { category: "food" }, { safetyNotes: "Meet at the door" }, { chatEnabled: false }, { waitlistEnabled: false },
      { priceType: "free" }, { rsvpOptions: ["going"] }, { locationLat: 41.9, locationLng: 12.5 }, { visibility: "invite_only" }, { maxAttendees: 9 }, { description: "Bring a coat" }];
    for (const body of [words(), { ...words(), locationName: undefined }]) {
      const make = (over: Row = {}) => call(a.owner, "POST", "/events", { ...body, title: `Dinner ${body.locationName ?? "somewhere"}`, ...over, publishNow: true }), first = await make();
      assert.equal(first.status, 201, got(first));
      for (const over of others) {
        const other = await make(over);
        if (body.locationName) { assert.deepEqual([other.status, other.body.error], [409, "duplicate_event"], `${JSON.stringify(over)} ${got(other)}`); continue; }
        assert.equal(other.status, 201, got(other));
        assert.notEqual(other.body.id, first.body.id, JSON.stringify(over));
        assert.equal((await make(over)).body.id, other.body.id, `the same again: ${JSON.stringify(over)}`);
      }
      assert.equal((await make()).body.id, first.body.id);
    }
    assert.equal(of(a.owner).length, 2 + others.length);
    assert.equal(count(`events WHERE host_id='${a.owner}' AND age_min=21 AND location_name IS NULL`), 1);
  });
  it("another event at the same place and hour is refused as before, and after a cancellation it can be made again", async () => {
    const host = person("dechost"), body = words(), make = (over: Row = {}) => call(host, "POST", "/events", { ...body, ...over, publishNow: true });
    const [late, first] = await during(INSERTS, () => make({ title: "Lunch" }), () => make());
    assert.equal(first.status, 201, got(first));
    assert.deepEqual([late.status, late.body.error], [409, "duplicate_event"], got(late));
    assert.equal((await make({ title: "Lunch" })).body.error, "duplicate_event");
    assert.equal((await call(host, "POST", `/events/${first.body.id}/cancel`, {})).status, 200);
    const again = await make();
    assert.equal(again.status, 201, got(again));
    assert.deepEqual(of(host).map((e) => e.state), ["cancelled", "open"]);
    assert.equal((await make()).body.id, again.body.id);
    const plain = () => call(host, "POST", "/events", { ...body, publishNow: false });
    assert.notEqual((await plain()).body.id, (await plain()).body.id, "what is not published is never merged");
  });
  it("an event without a place that was renamed since does not stand in the way of a new one", async () => {
    const host = person("dechost"), make = () => call(host, "POST", "/events", { ...words(), locationName: undefined, publishNow: true }), first = await make();
    assert.equal((await call(host, "PATCH", `/events/${first.body.id}`, { title: "Second round" })).status, 200);
    const next = await make();
    assert.equal(next.status, 201, got(next));
    assert.notEqual(next.body.id, first.body.id);
    assert.equal((await make()).body.id, next.body.id);
  });
  it("something that is put on the programme twice is there once", async () => {
    const t = event(), add = (title = "Welcome drinks") => call(t.host, "POST", `${t.at}/agenda-items`, { title });
    const first = await add(), again = await add();
    assert.deepEqual([first.status, again.status, JSON.stringify(again.body)], [201, 201, JSON.stringify(first.body)], got(again));
    assert.equal(count(`event_agenda_items WHERE event_id='${t.e}'`), 1);
    assert.equal((await add("Dessert")).status, 201);
    assert.equal(count(`event_agenda_items WHERE event_id='${t.e}'`), 2);
    assert.equal((await add("dessert")).body.title, "dessert", "written otherwise, it is something else");
    const [late, now] = await during(/INSERT INTO public\."event_agenda_items"/, () => add("Coffee"), () => add("Coffee"));
    assert.deepEqual([now.status, late.status, late.body.id], [201, 201, now.body.id], got(late));
  });
}

// ── Seats, invitations and the chat of an event ──────────────────────────────

function guests() {
  it("an event whose limit is taken away opens again, and those who waited are offered a place", async () => {
    const t = event({ max_attendees: 1 }), waits = person("decwaits"), waits2 = person("decwaits"), late = person("declate");
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    for (const who of [waits, waits2]) assert.equal((await t.rsvp(who, "going")).status, 202);
    const edited = await call(t.host, "PATCH", t.at, { maxAttendees: null });
    assert.deepEqual([edited.status, edited.body.state, t.state()], [200, "open", "open"], got(edited));
    await settled();
    assert.equal(count(`event_waitlist WHERE event_id='${t.e}' AND offer_expires_at>now()`), 2, "both are offered a place");
    const comes = await t.rsvp(late, "going");
    assert.deepEqual([comes.status, t.answer(late)], [200, "going"], got(comes));
    const accepted = await t.rsvp(waits, "going");
    assert.deepEqual([accepted.status, t.answer(waits)], [200, "going"], got(accepted));
  });
  it("somebody who queues while the limit is taken away is offered a place too", async () => {
    const t = event({ max_attendees: 1 }), waited = person("decwaits"), waits = person("decwaits");
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    assert.equal((await t.rsvp(waited, "going")).status, 202);
    const [queued, edited] = await during(/INSERT INTO public\."event_waitlist"/, () => t.rsvp(waits, "going"), () => call(t.host, "PATCH", t.at, { maxAttendees: null }));
    assert.deepEqual([queued.status, edited.status], [202, 200], got(queued));
    await settled();
    for (const who of [waited, waits]) assert.equal(count(`event_waitlist WHERE event_id='${t.e}' AND user_id='${who}' AND offer_expires_at>now()`), 1);
  });
  it("a limit that comes back while the queue is offered places ends the offers, and nothing is asked again and again", async () => {
    const t = event({ max_attendees: 1 }), waiting = Array.from({ length: 5 }, () => person("decwaits")), limit = (maxAttendees: number | null) => call(t.host, "PATCH", t.at, { maxAttendees });
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 202);
    await settled();
    const before = asked;
    const [taken, back] = await during(/claim_waitlist_seat/, async () => { const answer = await limit(null); await settled(); return answer; }, () => limit(1));
    await settled();
    assert.deepEqual([taken.status, back.status, t.state()], [200, 200, "waitlist"], got(back));
    assert.ok(asked - before < 200, `${asked - before} questions to the database`);
    assert.equal(count(`event_waitlist WHERE event_id='${t.e}' AND offer_expires_at IS NOT NULL`), 0);
    // Taken away for good: everybody is offered a place.
    assert.equal((await limit(null)).status, 200);
    await settled();
    assert.equal(count(`event_waitlist WHERE event_id='${t.e}' AND offer_expires_at>now()`), 5);
  });
  it("a higher limit that comes back while the queue is offered places leaves nobody in it without word while places are free", async () => {
    // before: whether everybody has an offer already when the new limit comes, so that those too many are withdrawn.
    for (const [max, before, offered] of [[10, false, 5], [3, false, 2], [3, true, 2]] as const) {
      const t = event({ max_attendees: 1 }), waiting = Array.from({ length: 5 }, () => person("decwaits")), limit = (maxAttendees: number | null) => call(t.host, "PATCH", t.at, { maxAttendees }), what = `${max} ${before}`;
      const offers = () => rows<{ user_id: string }>(`SELECT user_id FROM event_waitlist WHERE event_id='${t.e}' AND offer_expires_at>now() ORDER BY position`).map((r) => r.user_id);
      assert.equal((await t.rsvp(t.guest, "going")).status, 200);
      for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 202);
      await settled();
      const taken = async () => { const answer = await limit(null); await settled(); return answer; };
      const answers = before ? [await taken(), await limit(max)] : await during(/claim_waitlist_seat/, taken, () => limit(max));
      await settled();
      assert.deepEqual(answers.map((r) => r.status), [200, 200], what);
      assert.deepEqual(offers(), waiting.slice(0, offered), what);
      if (offered === 5) {
        for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 200);
        assert.deepEqual([t.state(), count(`event_rsvps WHERE event_id='${t.e}' AND status='going'`)], ["open", 6]);
        continue;
      }
      // Every place is taken or offered, and three still wait: whoever comes now waits behind them, and a place that is given up goes to the next.
      const late = person("declate"), comes = await t.rsvp(late, "going");
      assert.deepEqual([t.state(), comes.status, t.answer(late)], ["waitlist", 202, null], `${what} ${got(comes)}`);
      assert.equal((await call(waiting[0]!, "DELETE", `${t.at}/waitlist`)).status, 200);
      const yes = await call(waiting[1]!, "POST", `${t.at}/waitlist/accept`);
      await settled();
      assert.deepEqual([yes.status, t.answer(waiting[1]!), offers()], [200, "going", [waiting[2]]], `${what} ${got(yes)}`);
    }
  });
  it("an event whose free places are all offered takes newcomers into the queue, also when nobody else waits, and opens again after the offers", async () => {
    // How the last free place goes: the limit comes back after the offers, or during them, or somebody takes the one that was not offered.
    for (const [how, max] of [["after", 3], ["during", 3], ["taken", 4]] as const) for (const door of ["rsvp", "join", "waitlist"]) {
      const t = event({ max_attendees: 1 }), waiting = [person("decwaits"), person("decwaits")], limit = (maxAttendees: number | null) => call(t.host, "PATCH", t.at, { maxAttendees }), what = `${how} ${door}`;
      const offered = () => count(`event_waitlist WHERE event_id='${t.e}' AND offer_expires_at>now()`);
      assert.equal((await t.rsvp(t.guest, "going")).status, 200);
      for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 202);
      await settled();
      const taken = async () => { const answer = await limit(null); await settled(); return answer; };
      const answers = how === "during" ? await during(/claim_waitlist_seat/, taken, () => limit(max)) : [await taken(), await limit(max)];
      await settled();
      assert.deepEqual([...answers.map((r) => r.status), offered()], [200, 200, 2], what);
      if (how === "taken") {
        assert.equal(t.state(), "open", "one place is free");
        const early = person("decearly"), comes = await t.rsvp(early, "going");
        assert.deepEqual([comes.status, t.answer(early)], [200, "going"], got(comes));
        await settled();
      }
      const late = person("declate"), comes = await (door === "rsvp" ? t.rsvp(late, "going") : call(late, "POST", `${t.at}/${door}`));
      assert.deepEqual([comes.status, count(`event_waitlist WHERE event_id='${t.e}' AND user_id='${late}' AND offer_expires_at IS NULL`), t.state()], [door === "waitlist" ? 201 : 202, 1, "waitlist"], `${what} ${got(comes)}`);
      // The newcomer leaves the queue, and both offers run out or are given up: the places are free for everybody again.
      assert.equal((await call(late, "DELETE", `${t.at}/waitlist`)).status, 200);
      if (door === "waitlist") for (const who of waiting) assert.equal((await call(who, "DELETE", `${t.at}/waitlist`)).status, 200);
      else {
        exec(`SET session_replication_role=replica; UPDATE event_waitlist SET offer_expires_at=now()-interval '1 minute' WHERE event_id='${t.e}'; SET session_replication_role=origin`);
        await switched("events_waitlist_enabled", door === "rsvp", async () => { // also when the waitlist was switched off since
          const swept = await runSweep({ client: bridge.client });
          assert.deepEqual([swept.cleared, swept.failed, swept.unreadable], [2, 0, 0], JSON.stringify(swept));
        });
      }
      await settled();
      const next = person("decnext"), gets = await t.rsvp(next, "going");
      assert.deepEqual([gets.status, t.answer(next), t.state()], [200, "going", "open"], `${what} ${got(gets)}`);
    }
  });
  it("free places whose offers went without word are offered to whoever queues next", async () => {
    for (const how of ["gone", "run out"]) for (const door of ["rsvp", "join", "waitlist"]) {
      const t = event({ max_attendees: 1 }), waiting = [person("decwaits"), person("decwaits")], limit = (maxAttendees: number | null) => call(t.host, "PATCH", t.at, { maxAttendees }), what = `${how} ${door}`;
      const offered = (who: string) => count(`event_waitlist WHERE event_id='${t.e}' AND user_id='${who}' AND offer_expires_at>now()`);
      assert.equal((await t.rsvp(t.guest, "going")).status, 200);
      for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 202);
      await settled();
      assert.equal((await limit(null)).status, 200);
      await settled();
      assert.equal((await limit(3)).status, 200);
      await settled();
      assert.deepEqual([t.state(), ...waiting.map(offered)], ["waitlist", 1, 1], what);
      // Both offers go (their accounts are erased, or another server swept them), or have run out and wait for the sweep: nothing here looks at the event afterwards.
      exec(`SET session_replication_role=replica; ${how === "gone" ? "DELETE FROM event_waitlist" : "UPDATE event_waitlist SET offer_expires_at=now()-interval '1 minute'"} WHERE event_id='${t.e}'; SET session_replication_role=origin`);
      const late = person("declate"), comes = await (door === "rsvp" ? t.rsvp(late, "going") : call(late, "POST", `${t.at}/${door}`));
      await settled();
      assert.equal(comes.status, door === "waitlist" ? 201 : 202, `${what} ${got(comes)}`);
      assert.deepEqual([late, ...waiting].map(offered), [1, 0, 0], what);
      const yes = await call(late, "POST", `${t.at}/waitlist/accept`);
      await settled();
      assert.deepEqual([yes.status, t.answer(late), t.state()], [200, "going", "open"], `${what} ${got(yes)}`);
    }
  });
  it("neither the host who takes the limit away nor somebody who queues waits until everybody has been offered a place", async () => {
    const full = async () => {
      const t = event({ max_attendees: 1 }), waiting = [person("decwaits"), person("decwaits"), person("decwaits")];
      assert.equal((await t.rsvp(t.guest, "going")).status, 200);
      for (const who of waiting) assert.equal((await t.rsvp(who, "going")).status, 202);
      return { ...t, unlimited: () => call(t.host, "PATCH", t.at, { maxAttendees: null }), offered: () => count(`event_waitlist WHERE event_id='${t.e}' AND offer_expires_at>now()`) };
    };
    const t = await full(), edited = await answersBefore(/claim_waitlist_seat/, t.unlimited);
    assert.deepEqual([edited.status, edited.body.state, t.offered()], [200, "open", 3], got(edited));
    const t2 = await full(), comes = person("decwaits");
    const queued = await answersBefore(/claim_waitlist_seat/, () => {
      const offers = meeting!; // first the limit goes, while this person is being put into the queue, and only then the offers are held
      meeting = { at: /INSERT INTO public\."event_waitlist"/, go: async () => { assert.equal((await t2.unlimited()).status, 200); await settled(); assert.equal(t2.offered(), 3); meeting = offers; } };
      return t2.rsvp(comes, "going");
    });
    assert.deepEqual([queued.status, t2.offered()], [202, 4], got(queued));
  });
  it("whoever leaves an event leaves its chat, and the host stays in it", async () => {
    for (const leave of [["DELETE", "rsvp"], ["POST", "leave"], ["POST", "rsvp", { status: "cant_go" }], ["POST", "rsvp", { status: "interested" }]] as const) {
      const t = event();
      assert.equal((await t.rsvp(t.guest, "going")).status, 200);
      assert.equal(t.inChat(t.guest), true);
      const left = await call(t.guest, leave[0], `${t.at}/${leave[1]}`, leave[2]);
      assert.equal(left.status, 200, got(left));
      assert.equal(t.inChat(t.guest), false, leave.join(" "));
      const joined = await call(t.guest, "POST", `${t.at}/chat/join`);
      assert.equal(joined.status, 403, got(joined));
    }
    const t = event();
    await t.rsvp(t.host, "going");
    assert.equal((await call(t.host, "POST", `${t.at}/chat/join`)).status, 200);
    assert.equal((await call(t.host, "DELETE", `${t.at}/rsvp`)).status, 200);
    assert.equal(t.inChat(t.host), true);
    // Leaving on one phone while the answer of the other is still being carried out.
    const t2 = event();
    exec(`UPDATE events SET chat_thread_id=NULL WHERE id='${t2.e}'`);
    await t2.rsvp(t2.host, "going");
    await during(/INSERT INTO public\."message_thread_members"/, () => t2.rsvp(t2.guest, "going"), () => call(t2.guest, "DELETE", `${t2.at}/rsvp`));
    assert.deepEqual([t2.answer(t2.guest), t2.inChat(t2.guest)], [null, false]);
  });
  it("whoever leaves while the chat is being opened for them, or while they are let in, is not in it", async () => {
    const enters = /INSERT INTO public\."message_thread_members"/, leaves = (t: ReturnType<typeof event>, who: string) => () => call(who, "DELETE", `${t.at}/rsvp`);
    const t = event({ chat_enabled: false });
    for (const who of [t.host, t.guest]) await t.rsvp(who, "going");
    exec(`UPDATE events SET chat_enabled=true WHERE id='${t.e}'`);
    assert.equal((await call(t.host, "POST", `${t.at}/chat/join`)).status, 200);
    const [opened, left] = await during(enters, () => call(t.guest, "POST", `${t.at}/chat/join`), leaves(t, t.guest));
    assert.deepEqual([left.status, opened.status, t.inChat(t.guest)], [200, 403, false], got(opened));
    // The host lets somebody in who asked to join.
    const asks = person("decasks"), request = randomUUID();
    exec(`INSERT INTO event_join_requests(id,event_id,user_id,status) VALUES('${request}','${t.e}','${asks}','pending')`);
    const [approved, gone] = await during(enters, () => call(t.host, "POST", `${t.at}/join-requests/${request}/approve`), leaves(t, asks));
    assert.deepEqual([approved.status, gone.status, t.answer(asks), t.inChat(asks)], [200, 200, null, false], got(approved));
  });
  it("nobody is told that they are in the chat when they could not be written into it", async () => {
    const t = event({ chat_enabled: false });
    for (const who of [t.host, t.guest]) await t.rsvp(who, "going");
    exec(`UPDATE events SET chat_enabled=true WHERE id='${t.e}'`);
    assert.equal((await call(t.host, "POST", `${t.at}/chat/join`)).status, 200);
    const join = () => call(t.guest, "POST", `${t.at}/chat/join`), refused = await refusing("message_thread_members", join);
    assert.deepEqual([refused.status, refused.body.error, t.inChat(t.guest)], [503, "degraded_unavailable", false], got(refused));
    assert.match(refused.body.message, /try again/);
    assert.deepEqual([(await join()).status, t.inChat(t.guest)], [200, true]);
  });
  it("whoever is told that they are in the chat is in it, also while it is being made", async () => {
    const t = event({ chat_enabled: false, title: `Walk ${randomUUID()}` }), other = person("decguest");
    for (const who of [t.guest, other]) await t.rsvp(who, "going");
    exec(`UPDATE events SET chat_enabled=true WHERE id='${t.e}'`);
    const join = (who: string) => call(who, "POST", `${t.at}/chat/join`);
    const [first, second] = await during(/INSERT INTO public\."message_threads"/, () => join(t.guest), () => join(other));
    for (const [who, r] of [[t.guest, first], [other, second]] as const) {
      assert.deepEqual([r.status, r.body.threadId], [200, t.thread()], got(r));
      assert.equal(t.inChat(who), true);
    }
    assert.equal(count(`message_threads WHERE id='${t.thread()}'`), 1);
    assert.equal(count(`message_threads WHERE title=(SELECT title FROM events WHERE id='${t.e}')`), 1, "the thread that was not needed is gone");
  });
  it("inviting somebody again does not take back what they accepted, and tells them once", async () => {
    const t = event({ visibility: "invite_only" }), invite = () => call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
    const status = () => scalar(`SELECT status FROM event_invites WHERE event_id='${t.e}' AND invitee_id='${t.guest}'`);
    const first = await invite();
    assert.ok(first.status < 300, got(first));
    await settled();
    const again = await invite();
    await settled();
    assert.ok(again.status < 300, got(again));
    assert.equal(t.logged("user_invited"), 1);
    const id = scalar(`SELECT id FROM event_invites WHERE event_id='${t.e}'`)!, answer = (word: string) => call(t.guest, "POST", `${t.at}/invites/${id}/${word}`);
    const yes = await answer("accept");
    assert.equal(yes.status, 200, got(yes));
    assert.deepEqual([(await answer("accept")).status, status()], [200, "accepted"]);
    const third = await invite();
    assert.ok(third.status < 300, got(third));
    assert.equal(status(), "accepted");
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    exec(`UPDATE event_invites SET status='declined' WHERE id='${id}'`);
    assert.ok((await invite()).status < 300);
    assert.equal(status(), "pending");
    assert.deepEqual([(await answer("decline")).status, (await answer("decline")).status, status()], [200, 200, "declined"]);
    assert.equal((await answer("accept")).status, 400);
  });
  it("of two invitations at once only one is recorded, and the guest hears of it once", async () => {
    const t = event({ visibility: "invite_only" }), invite = () => call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
    exec(`UPDATE profiles SET expo_push_token='ExponentPushToken[${t.guest}]' WHERE id='${t.guest}'`);
    const heard = () => pushed.filter((p) => p.includes(t.guest)).length;
    const [late, first] = await during(/INSERT INTO public\."event_activity_log"/, invite, invite);
    await settled();
    assert.deepEqual([first.status, late.status, late.body.inviteId], [201, 201, first.body.inviteId], got(late));
    assert.deepEqual([t.logged("user_invited"), heard(), count(`notifications WHERE user_id='${t.guest}'`)], [1, 1, 1]);
  });
  it("of two hosts who invite the same person at once one is recorded, the guest hears of it once, and can accept", async () => {
    const RECORD = /INSERT INTO public\."event_activity_log"/, INVITATION = /INSERT INTO public\."event_invites"/;
    // hostFirst: whose request is overtaken. bare: an invitation is there already whose record is missing.
    for (const [at, hostFirst, bare] of [[RECORD, true, false], [RECORD, false, false], [INVITATION, true, false], [RECORD, true, true], [RECORD, false, true], [INVITATION, false, true]] as const) {
      const t = event({ visibility: "invite_only" }), second = person("deccohost"), invite = (who: string) => () => call(who, "POST", `${t.at}/invite`, { userId: t.guest });
      exec(`INSERT INTO event_roles(event_id,user_id,role) VALUES('${t.e}','${second}','co_host'); UPDATE profiles SET expo_push_token='ExponentPushToken[${t.guest}]' WHERE id='${t.guest}'`);
      if (bare) exec(`INSERT INTO event_invites(event_id,inviter_id,invitee_id,status) VALUES('${t.e}','${t.host}','${t.guest}','pending')`);
      const pair = [invite(t.host), invite(second)] as const, [late, first] = await during(at, pair[hostFirst ? 0 : 1], pair[hostFirst ? 1 : 0]);
      await settled();
      assert.deepEqual([first.status, late.status, late.body.inviteId], [201, 201, first.body.inviteId], `${at} ${hostFirst} ${bare} ${got(late)}`);
      assert.deepEqual([t.logged("user_invited"), pushed.filter((p) => p.includes(t.guest)).length, count(`notifications WHERE user_id='${t.guest}'`)], [1, 1, 1], `${at} ${hostFirst} ${bare}`);
      const yes = await call(t.guest, "POST", `${t.at}/invites/${first.body.inviteId}/accept`);
      assert.deepEqual([yes.status, t.answer(t.guest)], [200, "going"], `${at} ${got(yes)}`);
    }
  });
  it("an invitation that was accepted without getting a place is not taken back when the guest is invited again", async () => {
    const stored = (e: string) => scalar(`SELECT status FROM event_invites WHERE event_id='${e}'`);
    const open = async (over: Row, between = (_e: string) => {}) => {
      const t = event({ visibility: "invite_only", ...over }), invite = () => call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
      const first = await invite();
      assert.equal(first.status, 201, got(first));
      between(t.e);
      const yes = await call(t.guest, "POST", `${t.at}/invites/${first.body.inviteId}/accept`);
      assert.deepEqual([yes.status, stored(t.e), t.answer(t.guest) === "going"], [200, "accepted", false], got(yes));
      return { ...t, invite };
    };
    // Full, and without a queue.
    const t = await open({ max_attendees: 1, waitlist_enabled: false }, (e) => exec(`INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${e}',(SELECT host_id FROM events WHERE id='${e}'),'going'); UPDATE events SET state='full' WHERE id='${e}'`));
    const again = await t.invite();
    assert.deepEqual([again.status, again.body.status, stored(t.e)], [201, "accepted", "accepted"], got(again));
    assert.equal((await call(t.host, "PATCH", t.at, { maxAttendees: 5 })).status, 200);
    const going = await t.rsvp(t.guest, "going");
    assert.deepEqual([going.status, t.answer(t.guest)], [200, "going"], got(going));
    // Postponed, so that nobody gets a place.
    const t2 = await open({}, (e) => exec(`UPDATE events SET state='draft' WHERE id='${e}'`));
    assert.deepEqual([(await t2.invite()).body.status, stored(t2.e)], ["accepted", "accepted"]);
    // Who says after accepting that they can't come, or is moved there by the host, has given the place up: they are asked again.
    const t3 = event({ visibility: "invite_only" }), ask = () => call(t3.host, "POST", `${t3.at}/invite`, { userId: t3.guest }), id = (await ask()).body.inviteId;
    for (const gives of [() => t3.rsvp(t3.guest, "cant_go"), () => call(t3.host, "PATCH", `${t3.at}/attendees/${t3.guest}/status`, { status: "cant_go" })]) {
      assert.equal((await call(t3.guest, "POST", `${t3.at}/invites/${id}/accept`)).status, 200);
      assert.equal(t3.answer(t3.guest), "going");
      const gone = await gives();
      assert.deepEqual([gone.status, t3.answer(t3.guest)], [200, "cant_go"], got(gone));
      const asks = await ask();
      assert.deepEqual([asks.body.status, stored(t3.e)], ["pending", "pending"], got(asks));
    }
  });
  it("accepting again finishes what the first time did not: the guest gets the place that they were told of", async () => {
    const open = async (over: Row = {}) => {
      const t = event({ visibility: "invite_only", ...over });
      assert.equal((await call(t.host, "POST", `${t.at}/invite`, { userId: t.guest })).status, 201);
      const id = scalar(`SELECT id FROM event_invites WHERE event_id='${t.e}'`);
      return { ...t, accept: () => call(t.guest, "POST", `${t.at}/invites/${id}/accept`), waits: () => count(`event_waitlist WHERE event_id='${t.e}' AND user_id='${t.guest}'`) };
    };
    // The place could not be stored.
    const t = await open(), broken = await refusing("event_rsvps", t.accept);
    assert.deepEqual([broken.status, t.answer(t.guest)], [500, null], got(broken));
    for (const r of [await t.accept(), await t.accept()]) assert.deepEqual([r.status, r.body.status, t.answer(t.guest)], [200, "accepted", "going"], got(r));
    assert.equal(count(`event_attendees WHERE event_id='${t.e}' AND user_id='${t.guest}'`), 1);
    // They had said before that they can't come: accepting is the newer word. What they say after it is newer still.
    const t2 = await open();
    exec(`INSERT INTO event_rsvps(event_id,user_id,status,updated_at) VALUES('${t2.e}','${t2.guest}','cant_go',now()-interval '1 day'); UPDATE event_invites SET status='accepted',updated_at=now()-interval '1 hour' WHERE event_id='${t2.e}'`);
    assert.deepEqual([(await t2.accept()).status, t2.answer(t2.guest)], [200, "going"]);
    assert.equal((await t2.rsvp(t2.guest, "cant_go")).status, 200);
    assert.deepEqual([(await t2.accept()).status, t2.answer(t2.guest)], [200, "cant_go"]);
    // Somebody else took the last place: the guest waits in the queue.
    const t3 = await open({ max_attendees: 1 }), other = person("decother");
    const [late] = await during(/INSERT INTO public\."event_rsvps"/, t3.accept, async () => { exec(`INSERT INTO event_invites(event_id,inviter_id,invitee_id,status) VALUES('${t3.e}','${t3.host}','${other}','accepted'); INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${t3.e}','${other}','going'); UPDATE events SET state='full' WHERE id='${t3.e}'`); });
    assert.deepEqual([late.status, t3.answer(t3.guest), t3.waits()], [409, null, 0], got(late));
    for (const r of [await t3.accept(), await t3.accept()]) assert.deepEqual([r.status, r.body.status, t3.waits()], [200, "waitlisted", 1], got(r));
    // Whoever has left, was removed, or is banned is not seated by it.
    const t4 = await open();
    assert.equal((await t4.accept()).status, 200);
    assert.equal((await call(t4.guest, "DELETE", `${t4.at}/rsvp`)).status, 200);
    assert.deepEqual([(await t4.accept()).status, t4.answer(t4.guest)], [200, null]);
    exec(`UPDATE events SET state='full' WHERE id='${t4.e}'`);
    const full = await t4.accept();
    assert.deepEqual([full.status, full.body.status, t4.waits()], [200, "accepted", 0], `nor put into the queue: ${got(full)}`);
    // ... also not when they leave at the very moment that the place is being given.
    const t8 = await open();
    exec(`UPDATE event_invites SET status='accepted',updated_at=now()-interval '1 hour' WHERE event_id='${t8.e}'`);
    const [slow, left] = await during(/INSERT INTO public\."event_rsvps"/, t8.accept, async () => { assert.equal((await t8.rsvp(t8.guest, "going")).status, 200); return call(t8.guest, "DELETE", `${t8.at}/rsvp`); });
    assert.deepEqual([left.status, slow.status, t8.answer(t8.guest), count(`event_attendees WHERE event_id='${t8.e}' AND user_id='${t8.guest}'`)], [200, 200, null, 0], got(slow));
    const t5 = await open();
    assert.equal((await t5.accept()).status, 200);
    assert.equal((await call(t5.host, "DELETE", `${t5.at}/attendees/${t5.guest}`)).status, 200);
    assert.deepEqual([(await t5.accept()).status, t5.answer(t5.guest)], [200, null]);
    const t6 = await open();
    exec(`UPDATE event_invites SET status='accepted' WHERE event_id='${t6.e}'; INSERT INTO event_roles(event_id,user_id,role) VALUES('${t6.e}','${t6.guest}','banned')`);
    const banned = await t6.accept();
    assert.ok(banned.status >= 400, got(banned));
    assert.equal(t6.answer(t6.guest), null);
    // Left once, invited again, and the place could not be stored: the old goodbye does not count.
    const t7 = await open();
    await t7.accept();
    await call(t7.guest, "DELETE", `${t7.at}/rsvp`);
    assert.equal((await call(t7.host, "POST", `${t7.at}/invite`, { userId: t7.guest })).status, 201);
    assert.equal((await refusing("event_rsvps", t7.accept)).status, 500);
    assert.deepEqual([(await t7.accept()).status, t7.answer(t7.guest)], [200, "going"]);
  });
  it("whoever accepted and left can be invited again, hears of it, and accepts again", async () => {
    const t = event({ visibility: "invite_only" }), invite = () => call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
    const stored = () => scalar(`SELECT i.status||' '||coalesce((SELECT r.status::text FROM event_rsvps r WHERE r.event_id=i.event_id AND r.user_id=i.invitee_id),'nobody') FROM event_invites i WHERE i.event_id='${t.e}'`);
    const accept = async () => call(t.guest, "POST", `${t.at}/invites/${scalar(`SELECT id FROM event_invites WHERE event_id='${t.e}'`)}/accept`);
    await invite();
    assert.equal((await accept()).status, 200);
    assert.equal((await call(t.guest, "DELETE", `${t.at}/rsvp`)).status, 200);
    assert.equal(stored(), "accepted nobody");
    for (const r of [await invite(), await invite()]) assert.deepEqual([r.status, r.body.status, stored()], [201, "pending", "pending nobody"], got(r));
    assert.equal(t.logged("user_invited"), 2);
    assert.equal((await accept()).status, 200);
    assert.equal(stored(), "accepted going");
  });
  it("a guest whose place ended without a record is told once that they are invited again, and keeps what they accepted", async () => {
    // An older server beside this one deletes the answer and records nothing.
    const accepted = async () => {
      const t = event({ visibility: "invite_only" }), second = person("deccohost"), invite = (who = t.host) => call(who, "POST", `${t.at}/invite`, { userId: t.guest });
      exec(`INSERT INTO event_roles(event_id,user_id,role) VALUES('${t.e}','${second}','co_host'); UPDATE profiles SET expo_push_token='ExponentPushToken[${t.guest}]' WHERE id='${t.guest}'`);
      const first = await invite();
      assert.equal((await call(t.guest, "POST", `${t.at}/invites/${first.body.inviteId}/accept`)).status, 200);
      await settled();
      const heard = () => pushed.filter((p) => p.includes(t.guest)).length;
      assert.deepEqual([t.answer(t.guest), heard()], ["going", 1]);
      return { ...t, second, invite, heard, stored: () => scalar(`SELECT status FROM event_invites WHERE event_id='${t.e}'`),
        gone: () => exec(`DELETE FROM event_rsvps WHERE event_id='${t.e}' AND user_id='${t.guest}'; DELETE FROM event_attendees WHERE event_id='${t.e}' AND user_id='${t.guest}'`) };
    };
    const t = await accepted();
    t.gone();
    for (const who of [t.host, t.host, t.second]) { const r = await t.invite(who); await settled(); assert.deepEqual([r.status, r.body.status, t.stored(), t.heard()], [201, "accepted", "accepted", 2], got(r)); }
    assert.deepEqual([(await t.rsvp(t.guest, "going")).status, t.answer(t.guest)], [200, "going"]);
    // Two hosts at once.
    const t2 = await accepted();
    t2.gone();
    const both = await during(/INSERT INTO public\."event_activity_log"/, () => t2.invite(), () => t2.invite(t2.second));
    await settled();
    assert.deepEqual([both.map((r) => r.status), t2.heard()], [[201, 201], 2]);
    // The record of it fails: the host is asked to invite again, and then the guest is told.
    const t3 = await accepted();
    t3.gone();
    const broken = await refusing("event_activity_log", () => t3.invite());
    await settled();
    assert.deepEqual([broken.status, t3.stored(), t3.heard()], [503, "accepted", 1], got(broken));
    assert.equal((await t3.invite()).status, 201);
    await settled();
    assert.equal(t3.heard(), 2);
    // Whoever has their place hears nothing, also when the record of their invitation is missing.
    const t4 = await accepted();
    exec(`DELETE FROM event_activity_log WHERE event_id='${t4.e}'`);
    for (let i = 0; i < 2; i += 1) { const r = await t4.invite(); await settled(); assert.deepEqual([r.status, r.body.status, t4.heard(), t4.logged("user_invited")], [201, "accepted", 1, 1], got(r)); }
    // ... and without a place, once, not once for each record.
    t4.gone();
    exec(`DELETE FROM event_activity_log WHERE event_id='${t4.e}'`);
    for (let i = 0; i < 2; i += 1) { assert.equal((await t4.invite()).status, 201); await settled(); assert.equal(t4.heard(), 2); }
    // Across a block with the host nobody is told, and a co-host who invites sees no difference.
    const t5 = await accepted();
    t5.gone();
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${t5.guest}','${t5.host}')`);
    const quiet = await t5.invite(t5.second);
    await settled();
    assert.deepEqual([quiet.status, quiet.body.status, t5.heard()], [201, "accepted", 1], got(quiet));
    exec(`DELETE FROM blocks WHERE blocker_id='${t5.guest}'`); // nobody was told, so that does not count as having told them
    assert.equal((await t5.invite(t5.second)).status, 201);
    await settled();
    assert.equal(t5.heard(), 2);
  });
  it("a guest who is invited again while they cannot come is told once more when they can", async () => {
    const accepted = async (over: Row, between: (e: string) => void) => {
      const t = event({ visibility: "invite_only", ...over }), first = await call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
      assert.equal(first.status, 201, got(first));
      await settled();
      between(t.e);
      const yes = await call(t.guest, "POST", `${t.at}/invites/${first.body.inviteId}/accept`);
      assert.deepEqual([yes.status, t.answer(t.guest) === "going"], [200, false], got(yes));
      exec(`UPDATE profiles SET expo_push_token='ExponentPushToken[${t.guest}]' WHERE id='${t.guest}'`);
      const heard = () => pushed.filter((p) => p.includes(t.guest)).length;
      return { ...t, heard, invite: async () => { const before = heard(), r = await call(t.host, "POST", `${t.at}/invite`, { userId: t.guest }); await settled(); assert.deepEqual([r.status, r.body.status], [201, "accepted"], got(r)); return heard() - before; } };
    };
    const seated = (e: string, who: string) => exec(`INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${e}','${who}','going'); UPDATE events SET state='full' WHERE id='${e}'`);
    // Full, without a queue; then somebody leaves.
    const other = person("decother"), t = await accepted({ max_attendees: 1, waitlist_enabled: false }, (e) => seated(e, other));
    assert.deepEqual([await t.invite(), await t.invite(), (await t.rsvp(t.guest, "going")).status], [1, 0, 403]);
    assert.equal((await call(other, "DELETE", `${t.at}/rsvp`)).status, 200);
    assert.deepEqual([t.state(), await t.invite(), await t.invite()], ["open", 1, 0]);
    assert.deepEqual([(await t.rsvp(t.guest, "going")).status, t.answer(t.guest)], [200, "going"]);
    // Postponed, and published again.
    const t2 = await accepted({ location_name: "Park" }, (e) => exec(`UPDATE events SET state='draft' WHERE id='${e}'`));
    assert.deepEqual([await t2.invite(), await t2.invite(), (await t2.rsvp(t2.guest, "going")).status], [1, 0, 403]);
    const again = await call(t2.host, "POST", `${t2.at}/publish`);
    await settled();
    assert.deepEqual([again.status, t2.state()], [200, "open"], got(again));
    assert.deepEqual([await t2.invite(), await t2.invite()], [1, 0]);
    assert.deepEqual([(await t2.rsvp(t2.guest, "going")).status, t2.answer(t2.guest)], [200, "going"]);
    // Postponed, published, and full, with a queue: they can wait for a place. When one is free they are told of that too.
    const full = person("decother"), t3 = await accepted({ max_attendees: 1 }, (e) => exec(`UPDATE events SET state='draft' WHERE id='${e}'`));
    assert.equal(await t3.invite(), 1);
    exec(`UPDATE events SET state='open' WHERE id='${t3.e}'`);
    seated(t3.e, full);
    exec(`UPDATE events SET state='waitlist' WHERE id='${t3.e}'`);
    assert.deepEqual([await t3.invite(), await t3.invite()], [1, 0]);
    assert.equal((await call(full, "DELETE", `${t3.at}/rsvp`)).status, 200);
    assert.deepEqual([t3.state(), await t3.invite(), await t3.invite()], ["open", 1, 0]);
    // The host takes no answers for now.
    const t4 = await accepted({}, (e) => exec(`UPDATE events SET state='draft' WHERE id='${e}'`));
    exec(`UPDATE events SET state='open',rsvp_closed=true WHERE id='${t4.e}'`);
    assert.deepEqual([await t4.invite(), await t4.invite(), (await t4.rsvp(t4.guest, "going")).status], [1, 0, 403]);
    exec(`UPDATE events SET rsvp_closed=false WHERE id='${t4.e}'`);
    assert.deepEqual([await t4.invite(), await t4.invite()], [1, 0]);
  });
  it("an invitation that was made again without its record is finished by the next one, and the guest hears of it once", async () => {
    for (const ends of ["decline", "leave"]) {
      const t = event({ visibility: "invite_only" }), invite = () => call(t.host, "POST", `${t.at}/invite`, { userId: t.guest }), first = await invite(), at = `${t.at}/invites/${first.body.inviteId}`;
      if (ends === "decline") assert.equal((await call(t.guest, "POST", `${at}/decline`)).status, 200);
      else { assert.equal((await call(t.guest, "POST", `${at}/accept`)).status, 200); assert.equal((await call(t.guest, "DELETE", `${t.at}/rsvp`)).status, 200); }
      await settled();
      exec(`UPDATE profiles SET expo_push_token='ExponentPushToken[${t.guest}]' WHERE id='${t.guest}'`);
      const heard = () => pushed.filter((p) => p.includes(t.guest)).length, broken = await refusing("event_activity_log", invite);
      await settled();
      assert.deepEqual([broken.status, heard()], [503, 0], `${ends} ${got(broken)}`);
      for (let i = 0; i < 2; i += 1) { const r = await invite(); await settled(); assert.deepEqual([r.status, r.body.status, heard(), t.logged("user_invited")], [201, "pending", 1, 2], `${ends} ${got(r)}`); }
      assert.deepEqual([(await call(t.guest, "POST", `${at}/accept`)).status, t.answer(t.guest)], [200, "going"]);
    }
  });
  it("an invitation to an event that was cancelled is not accepted any more", async () => {
    const t = event({ visibility: "invite_only" });
    await call(t.host, "POST", `${t.at}/invite`, { userId: t.guest });
    const id = scalar(`SELECT id FROM event_invites WHERE event_id='${t.e}'`)!;
    assert.equal((await call(t.host, "POST", `${t.at}/cancel`, {})).status, 200);
    const late = await call(t.guest, "POST", `${t.at}/invites/${id}/accept`);
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    assert.match(late.body.message, /cancelled/);
    assert.equal(scalar(`SELECT status FROM event_invites WHERE id='${id}'`), "pending");
  });
  it("the same action twice gets the same answer and is recorded once", async () => {
    const t = event();
    await t.rsvp(t.guest, "going");
    for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"]] as const) {
      const again = await call(t.guest, method, `${t.at}/${path}`);
      assert.deepEqual([again.status, again.body], [200, { ok: true }], got(again));
    }
    assert.equal(t.logged("left"), 1);
    const stranger = await call(person("decother"), "DELETE", `${t.at}/rsvp`);
    assert.equal(stranger.status, 404, got(stranger));

    const postpone = () => call(t.host, "POST", `${t.at}/postpone`, {});
    const [put, off] = [await postpone(), await postpone()];
    assert.deepEqual([put.status, off.status, off.body], [200, 200, put.body], got(off));
    assert.deepEqual([t.state(), t.logged("postponed")], ["draft", 1]);
    exec(`UPDATE events SET location_name='Pier ${t.e.slice(0, 6)}' WHERE id='${t.e}'`);
    const publish = () => call(t.host, "POST", `${t.at}/publish`, {});
    const [out, twice] = [await publish(), await publish()];
    assert.deepEqual([out.status, twice.status, twice.body.id, twice.body.state], [200, 200, t.e, "open"], `${got(out)} ${got(twice)}`);
    assert.equal(t.logged("published") <= 1, true);

    const remind = (note?: string) => call(t.guest, "POST", `${t.at}/reminders`, { remindAt: inDays(2), ...(note ? { note } : {}) });
    await t.rsvp(t.guest, "going");
    const [set, reset] = [await remind(), await remind()];
    assert.deepEqual([set.status, reset.status, JSON.stringify(reset.body)], [201, 201, JSON.stringify(set.body)], got(reset));
    assert.equal(count(`event_reminders WHERE event_id='${t.e}'`), 1);
    assert.equal((await remind("Bring shoes")).status, 400);
  });
  it("the same action sent twice at once is done once, and both are told that it is done", async () => {
    const writes = /UPDATE public\."events"/, twice = async (at: RegExp, act: () => Promise<Answer>) => { const [late, first] = await during(at, act, act); assert.deepEqual([first.status, late.status], [200, 200], `${got(first)} ${got(late)}`); return [late, first] as const; };
    const t = event({ location_name: `Pier ${randomUUID()}` });
    await twice(writes, () => call(t.host, "POST", `${t.at}/postpone`, {}));
    assert.deepEqual([t.state(), t.logged("postponed")], ["draft", 1]);
    const [late] = await twice(/UPDATE public\."events" .*state/s, () => call(t.host, "POST", `${t.at}/publish`, {}));
    assert.deepEqual([late.body.id, late.body.state, t.state(), t.logged("published")], [t.e, "open", "open", 1], got(late));
    const decides = /UPDATE public\."event_invites"/;
    for (const [word, stored, answer] of [["accept", "accepted", "going"], ["decline", "declined", null]] as const) {
      const e = event({ visibility: "invite_only" });
      await call(e.host, "POST", `${e.at}/invite`, { userId: e.guest });
      const id = scalar(`SELECT id FROM event_invites WHERE event_id='${e.e}'`);
      await twice(decides, () => call(e.guest, "POST", `${e.at}/invites/${id}/${word}`));
      assert.deepEqual([scalar(`SELECT status FROM event_invites WHERE id='${id}'`), e.answer(e.guest)], [stored, answer]);
      // The other answer at the same moment: the first one stands, and the late one is told so.
      const o = event({ visibility: "invite_only" });
      await call(o.host, "POST", `${o.at}/invite`, { userId: o.guest });
      const oid = scalar(`SELECT id FROM event_invites WHERE event_id='${o.e}'`), say = (w: string) => () => call(o.guest, "POST", `${o.at}/invites/${oid}/${w}`);
      const [refused, stands] = await during(decides, say(word === "accept" ? "decline" : "accept"), say(word));
      assert.deepEqual([stands.status, refused.status, scalar(`SELECT status FROM event_invites WHERE id='${oid}'`)], [200, 409, stored], got(refused));
    }
  });
  it("somebody who left once and waits in the queue now is not told that they are out of it", async () => {
    const t = event({ max_attendees: 1 }), other = person("decother");
    assert.equal((await t.rsvp(t.guest, "going")).status, 200);
    assert.equal((await call(t.guest, "DELETE", `${t.at}/rsvp`)).status, 200);
    assert.equal((await t.rsvp(other, "going")).status, 200);
    assert.equal((await t.rsvp(t.guest, "going")).status, 202);
    for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"]] as const) {
      const r = await call(t.guest, method, `${t.at}/${path}`);
      assert.deepEqual([r.status, count(`event_waitlist WHERE event_id='${t.e}' AND user_id='${t.guest}'`)], [404, 1], got(r));
    }
  });
}

// ── Meetups ──────────────────────────────────────────────────────────────────

function meetups(withMigration: boolean) {
  const meetup = () => {
    const m = randomUUID(), creator = person("deccreator"), guest = person("decguest");
    exec(`INSERT INTO meetups(id,creator_id,title,status) VALUES('${m}','${creator}','Coffee','active'); INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES('${m}','${guest}','pending')`);
    return { m, creator, guest, say: (status: string) => call(guest, "POST", `/meetups/${m}/rsvp`, { status }), cancel: () => call(creator, "DELETE", `/meetups/${m}`),
      stored: () => scalar(`SELECT status FROM meetup_invites WHERE meetup_id='${m}' AND user_id='${guest}'`) };
  };
  it("an answer to a meetup is stored, and changed as often as somebody likes", async () => {
    const t = meetup();
    for (const word of ["going", "maybe", "declined", "going"]) assert.deepEqual([(await t.say(word)).status, t.stored()], [200, word]);
  });
  if (withMigration) it("nobody is told that they are going to a meetup that was cancelled in the meantime", async () => {
    for (const word of ["going", "maybe"]) {
      const t = meetup(), [late, cancelled] = await during(/INSERT INTO public\."meetup_invites"/, () => t.say(word), t.cancel), after = await t.say(word);
      assert.equal(cancelled.status, 200, got(cancelled));
      assert.deepEqual([late.status, late.body.error, late.body.message], [after.status, after.body.error, after.body.message], got(late));
      assert.match(late.body.message, /cancelled/);
      assert.equal(t.stored(), "cancelled");
    }
  });
}

for (const withMigration of [false, true]) describe(`decisions about events and meetups ${withMigration ? "with" : "without"} 4480`, { skip }, () => {
  const copy = `event_decisions_${withMigration ? "new" : "old"}_${process.pid}`;
  before(() => open(copy, withMigration));
  after(() => close(copy));
  describe("the plan of a trip", () => plans(withMigration));
  describe("the start", starts);
  describe("making an event", making);
  describe("guests", guests);
  describe("meetups", () => meetups(withMigration));
});

describe("4480 itself", { skip }, () => {
  const copy = `event_decisions_file_${process.pid}`;
  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    if (installed()) run(ROLLBACK());
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });
  const index = () => scalar("SELECT replace(pg_get_indexdef('public.trip_plan_items_source_uniq'::regclass),chr(10),' ')")!;
  const plan = (t: string, who: string, source: string, type = "event") => psql(`INSERT INTO trip_plan_items(trip_id,creator_id,title,source_type,source_id) VALUES('${t}','${who}','x','${type}','${source}')`);

  it("goes on twice, off, and on again, and no row that was there is changed", () => {
    const a = trip(), source = randomUUID(), m = randomUUID();
    assert.equal(plan(a.t, a.b, source).status, 0);
    exec(`INSERT INTO meetups(id,creator_id,title,status) VALUES('${m}','${a.owner}','Coffee','cancelled'); INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES('${m}','${a.b}','going')`);
    const all = () => scalar("SELECT md5((SELECT string_agg(i::text,',' ORDER BY i.id) FROM trip_plan_items i)||(SELECT string_agg(i::text,',' ORDER BY i.id) FROM meetup_invites i))"), had = all(), old = index();
    run(MIGRATION());
    const now = index();
    assert.notEqual(now, old);
    run(MIGRATION());
    assert.deepEqual([index(), all()], [now, had]);
    run(ROLLBACK());
    assert.deepEqual([index(), installed(), all()], [old, false, had]);
    run(MIGRATION());
    assert.deepEqual([index(), all()], [now, had]);
    // What the server did with that row before is still possible: "can't go", and taking the meetup or the person away.
    exec(`UPDATE meetup_invites SET status='declined' WHERE meetup_id='${m}'`);
    assert.match(psql(`UPDATE meetup_invites SET status='going' WHERE meetup_id='${m}'`).stderr, /meetup_cancelled/);
  });
  it("counts a private item for its maker alone, a shared one for the trip, and any other source as before", () => {
    const a = trip(), source = randomUUID();
    assert.deepEqual([plan(a.t, a.b, source).status, plan(a.t, a.c, source).status], [0, 0]);
    assert.match(plan(a.t, a.b, source).stderr, /trip_plan_items_source_uniq/);
    a.share(source); // both makers show theirs to the trip: nothing they do later is refused for it
    assert.match(plan(a.t, a.owner, source).stderr, /trip_plan_items_source_uniq/);
    const gem = randomUUID(), other = randomUUID();
    assert.deepEqual([plan(a.t, a.b, gem, "hidden_gem").status, plan(a.t, a.c, gem, "hidden_gem").status], [0, 0]);
    assert.match(plan(a.t, a.b, gem, "hidden_gem").stderr, /trip_plan_items_source_uniq/);
    assert.equal(plan(a.t, a.b, other, "opportunity").status, 0);
    assert.match(plan(a.t, a.c, other, "opportunity").stderr, /trip_plan_items_source_uniq/);
  });
  /** `first` writes and has not committed yet, `second` waits for it, and only then `first` commits. What `second` got: an error code, or "stored". */
  async function waits(first: string, second: string): Promise<string> {
    const [a, b] = [new pg.Client(urlOf(copy)), new pg.Client(urlOf(copy))];
    try {
      await a.connect(); await b.connect();
      await a.query(`BEGIN; ${first}`);
      const pid = (await b.query("SELECT pg_backend_pid() pid")).rows[0].pid;
      let done = "";
      const answer = b.query(second).then(() => (done = "stored"), (e: any) => (done = String(e.code)));
      while (!done && scalar(`SELECT cardinality(pg_blocking_pids(${pid}))>0`) !== "t") await new Promise((ok) => setTimeout(ok, 5));
      assert.equal(done, "", "the second did not wait for the first");
      await a.query("COMMIT");
      await answer;
      return done;
    } finally { await a.end(); await b.end(); }
  }
  it("holds back a yes to a meetup that is being cancelled, and refuses it then", async () => {
    const a = trip(), m = randomUUID();
    exec(`INSERT INTO meetups(id,creator_id,title,status) VALUES('${m}','${a.owner}','Coffee','active'); INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES('${m}','${a.b}','pending')`);
    assert.equal(await waits(`UPDATE meetups SET status='cancelled' WHERE id='${m}'`, `UPDATE meetup_invites SET status='going' WHERE meetup_id='${m}'`), "P4480");
    assert.equal(scalar(`SELECT status FROM meetup_invites WHERE meetup_id='${m}'`), "pending");
  });
  it("holds back a member who adds what another is adding for the whole trip, and refuses it then", async () => {
    const a = trip(), source = randomUUID(), add = (who: string, hidden: boolean) => `INSERT INTO trip_plan_items(trip_id,creator_id,title,source_type,source_id,location_is_private) VALUES('${a.t}','${who}','x','place','${source}',${hidden})`;
    assert.equal(await waits(add(a.b, false), add(a.c, false)), "23505");
    assert.equal(a.live(source).length, 1);
  });
  it("comes off without losing an item when two members have added the same thing, and goes on again", () => {
    const had = count("trip_plan_items"), now = index();
    assert.match(run(ROLLBACK()), /WARNING/);
    assert.deepEqual([index(), installed(), count("trip_plan_items")], [now, false, had]);
    run(MIGRATION());
    assert.deepEqual([index(), installed()], [now, true]);
  });
  it("brings the index of its earlier text, which did not name the gems, up to date", () => {
    const now = index();
    run(MIGRATION());
    exec(`BEGIN; DROP INDEX trip_plan_items_source_uniq; CREATE UNIQUE INDEX trip_plan_items_source_uniq ON trip_plan_items (trip_id,source_type,source_id,
      (CASE WHEN source_type IN ('event','meetup','place') THEN creator_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END)) WHERE source_id IS NOT NULL AND removed_at IS NULL AND source_type<>'hidden_gem'; COMMIT`);
    assert.match(psql(MIGRATION()).stderr, /PRECONDITION FAILED/, "another index is not replaced");
    exec(`BEGIN; DROP INDEX trip_plan_items_source_uniq; DELETE FROM trip_plan_items; CREATE UNIQUE INDEX trip_plan_items_source_uniq ON trip_plan_items (trip_id,source_type,source_id,
      (CASE WHEN source_type IN ('event','meetup','place') THEN creator_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END)) WHERE source_id IS NOT NULL AND removed_at IS NULL; COMMIT`);
    run(MIGRATION());
    assert.deepEqual([index(), index().includes("hidden_gem")], [now, true]);
  });
});

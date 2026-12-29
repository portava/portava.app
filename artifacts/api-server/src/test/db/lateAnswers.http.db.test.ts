/**
 * An answer that comes too late does not undo the one before it: meetups, join requests, trip proposals, invite links,
 * trips, Buddy profiles, reservations, Autopilot, phone codes and the small administrator places. Over HTTP through the
 * real routes and PostgreSQL, on two structures:
 *
 *   without 4470 and 4471   a copy of the database this suite is given, with both taken out where they are installed
 *   with both               every check, also those that only the database can hold
 *
 * The two answers meet in a fixed way: `during` lets a second request finish at the moment the first one is about to
 * send the named statement, after everything it has read. Nothing waits for a clock. `refusing` lets the database refuse
 * a named statement a number of times, as one that takes too long is refused: what is said and what is left must be
 * true then, and the same request again must finish the work. Real: routes, supabase-js,
 * triggers, functions. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { applyProposal } from "../../compass/CompassAutopilotEngine.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATIONS = ["4470_meetup_confirm_and_invite_link", "4471_trip_proposal_expiry", "4473_trip_places_under_the_lock", "4474_trip_proposal_finished_plan"].map((name) => file(`../../migrations/${name}.sql`));
const ROLLBACKS = ["4474-trip-proposal-finished-plan", "4473-trip-places-under-the-lock", "4471-trip-proposal-expiry", "4470-meetup-confirm-and-invite-link"].map((name) => file(`../../../../../db/rollback/2026-12-28-${name}-rollback.sql`));
const installed = () => scalar("SELECT to_regprocedure('public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "", admin2 = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refusal: { at: RegExp; left: number } | null = null;
const signedIn: Record<string, string> = {};
/** What was sent to phones: the body of each request to the push service. */
const pushed: string[] = [];
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    if (refusal && refusal.left > 0 && statements.some((s) => refusal!.at.test(s))) {
      refusal.left -= 1;
      throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    }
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
/** The database refuses the statement `at` the next `times` times while `what` runs. */
async function refusing<T>(at: RegExp, times: number, what: () => Promise<T>): Promise<T> {
  refusal = { at, left: times };
  try {
    const answer = await what();
    await settled();
    assert.equal(refusal.left < times, true, `nothing was sent that is ${at}: ${JSON.stringify(answer)}`);
    return answer;
  } finally { refusal = null; }
}
/** What a route still does after its answer (notices, trust events) is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}
/** `count` once those that are expected have come, and once nothing more is on its way. */
async function counted(count: () => number, expected: number): Promise<void> {
  for (let tries = 0; count() < expected && tries < 100; tries += 1) await settled();
  await settled();
  assert.equal(count(), expected);
}

async function open(copy: string, withMigrations: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigrations !== installed()) for (const sql of withMigrations ? MIGRATIONS : ROLLBACKS) run(sql);
  exec(["rent_buddy_enabled", "trust_engine_enabled", "reservation_import_enabled", "COMPASS_ENABLED", "push_notifications_enabled"].map((flag) =>
    `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://late-answers.invalid", tokens: () => signedIn });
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
  for (const name of ["meetups", "events", "trips-expansion", "tripDecisions", "tripReservations", "compassAutopilot", "phoneVerification", "rentABuddySpec", "adminFeatured", "reviews", "memories", "trips", "requests"]) {
    app.use("/api", (await import(`../../routes/${name}.js`)).default);
  }
  app.use("/api", (await import("../../server/trips/commandRoute.js")).default);
  app.use("/api", (await import("../../routes/rentABuddy.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  [admin, admin2] = [person("lateadmin"), person("lateadmin")];
  exec(`UPDATE profiles SET role='admin' WHERE id IN ('${admin}','${admin2}')`);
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
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": randomUUID(), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => JSON.stringify(a.body);
const wrote = (table: string) => new RegExp(`UPDATE public\\."${table}"`);

// ── Meetups ──────────────────────────────────────────────────────────────────

function meetup(tripId: string | null = null, owner?: string) {
  const m = randomUUID(), x = randomUUID(), y = randomUUID(), creator = owner ?? person("latecreator"), guest = person("lateguest");
  exec(`INSERT INTO meetups(id,creator_id,title,status,trip_id) VALUES('${m}','${creator}','Coffee','active',${tripId ? `'${tripId}'` : "NULL"});
    INSERT INTO meetup_time_options(id,meetup_id,proposed_date,time_block) VALUES('${x}','${m}','2027-03-01','morning'),('${y}','${m}','2027-03-02','evening');
    INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES('${m}','${guest}','going')`);
  return { m, x, y, creator, guest, confirm: (option: string) => call(creator, "POST", `/meetups/${m}/confirm-time`, { optionId: option }),
    cancel: () => call(creator, "DELETE", `/meetups/${m}`),
    stored: () => one<Row>(`SELECT status,to_char(starts_at AT TIME ZONE 'UTC','MM-DD HH24') AS starts,(SELECT json_agg(id) FROM meetup_time_options WHERE meetup_id='${m}' AND confirmed) AS confirmed FROM meetups WHERE id='${m}'`),
    told: (n: number) => counted(() => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${guest}'`)), n) };
}
/** The first write of a confirmation, as separate statements or as one function. */
const CONFIRMS = /UPDATE public\."meetup|public\."confirm_meetup_time"/;

function meetups() {
  it("a meetup that is cancelled while its time is being confirmed stays cancelled, and nobody is told a time", async () => {
    const t = meetup();
    const [late, cancelled] = await during(CONFIRMS, () => t.confirm(t.x), t.cancel);
    assert.equal(cancelled.status, 200, got(cancelled));
    assert.deepEqual(t.stored(), { status: "cancelled", starts: null, confirmed: null });
    assert.equal(late.status, 409, got(late));
    assert.match(late.body.message, /was cancelled/);
    await t.told(0);
  });
  it("two times confirmed at once leave one, and the later one is told that it changed", async () => {
    const t = meetup();
    const [late, first] = await during(CONFIRMS, () => t.confirm(t.x), () => t.confirm(t.y));
    assert.equal(first.status, 200, got(first));
    assert.deepEqual(t.stored(), { status: "confirmed", starts: "03-02 18", confirmed: [t.y] });
    assert.equal(late.status, 409, got(late));
    assert.equal(late.body.error, "conflict");
    await t.told(1);
  });
  it("a confirmed time can still be changed, and confirming it again tells nobody twice", async () => {
    const t = meetup();
    assert.equal((await t.confirm(t.x)).status, 200);
    const again = await t.confirm(t.x);
    assert.deepEqual([again.status, again.body.status, again.body.meetup?.id], [200, "confirmed", t.m], got(again));
    await t.told(1);
    assert.equal((await t.confirm(t.y)).status, 200);
    assert.deepEqual(t.stored(), { status: "confirmed", starts: "03-02 18", confirmed: [t.y] });
  });
  it("a cancelled meetup is not opened again by an edit, and its words can still be corrected", async () => {
    const t = meetup();
    await t.cancel();
    const opened = await call(t.creator, "PATCH", `/meetups/${t.m}`, { status: "active" });
    assert.equal(t.stored().status, "cancelled");
    assert.equal(opened.status, 409, got(opened));
    assert.equal((await call(t.creator, "PATCH", `/meetups/${t.m}`, { title: "Tea" })).status, 200);
    assert.equal((await call(t.creator, "PATCH", `/meetups/${t.m}`, { status: "cancelled" })).status, 200);
    const t2 = meetup();
    const [late] = await during(wrote("meetups"), () => call(t2.creator, "PATCH", `/meetups/${t2.m}`, { status: "active" }), t2.cancel);
    assert.equal(t2.stored().status, "cancelled");
    assert.equal(late.status, 409, got(late));
  });
  it("the chat is told once that a meetup was cancelled, also when the invitations could not be stored at first", async () => {
    const ofTrip = () => {
      const a = trip(), t = meetup(a.t, a.owner), thread = scalar(`SELECT id FROM message_threads WHERE trip_id='${a.t}' AND thread_type='trip'`) ?? randomUUID();
      exec(`INSERT INTO message_threads(id,trip_id,thread_type) VALUES('${thread}','${a.t}','trip') ON CONFLICT DO NOTHING; UPDATE meetup_invites SET status='pending' WHERE meetup_id='${t.m}'`);
      return { ...t, said: (n: number) => counted(() => Number(scalar(`SELECT count(*) FROM messages WHERE thread_id='${thread}' AND subtype='meetup_cancelled'`)), n) };
    };
    const a = ofTrip();
    assert.equal((await a.cancel()).status, 200);
    await a.said(1);
    assert.equal((await a.cancel()).status, 200);
    await a.said(1);
    const b = ofTrip();
    assert.equal((await refusing(wrote("meetup_invites"), 1, b.cancel)).status, 500);
    assert.equal((await b.cancel()).status, 200);
    assert.deepEqual([b.stored().status, scalar(`SELECT status FROM meetup_invites WHERE meetup_id='${b.m}'`)], ["cancelled", "cancelled"]);
    await b.said(1);
  });
}

// ── Join requests of an event ────────────────────────────────────────────────

function joinRequest(max: number | null = null) {
  const e = randomUUID(), host = person("latehost"), cohost = person("latecohost"), guest = person("lateguest");
  exec(`INSERT INTO events(id,host_id,title,state,visibility,starts_at,ends_at,max_attendees,waitlist_enabled) VALUES('${e}','${host}','Walk','open','public',now()+interval '3 days',now()+interval '3 days 2 hours',${max},${max !== null});
    INSERT INTO event_roles(event_id,user_id,role) VALUES('${e}','${cohost}','co_host');
    INSERT INTO event_join_requests(event_id,user_id) VALUES('${e}','${guest}')`);
  return { e, host, cohost, guest, answer: (who: string, action: string) => call(who, "PATCH", `/events/${e}/requests/${guest}`, { action }),
    stored: () => one<Row>(`SELECT (SELECT status FROM event_join_requests WHERE event_id='${e}' AND user_id='${guest}') AS request,
      (SELECT status::text FROM event_rsvps WHERE event_id='${e}' AND user_id='${guest}') AS seat`),
    fill: () => exec(`INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${e}','${host}','going')`),
    queued: () => Number(scalar(`SELECT count(*) FROM event_waitlist WHERE event_id='${e}' AND user_id='${guest}'`)),
    token: () => exec(`UPDATE profiles SET expo_push_token='ExponentPushToken[${guest}]' WHERE id='${guest}'`),
    told: (n: number) => counted(() => pushed.filter((p) => p.includes(guest) && p.includes("event_request_decision")).length, n) };
}
const SEATS = /INSERT INTO public\."event_rsvps"|UPDATE public\."event_rsvps"|public\."seat_approved_guest"/, QUEUES = /INSERT INTO public\."event_waitlist"|public\."queue_approved_guest"/;
/** The last step of giving up a place: its record, or both at once. */
const LEAVES = /INSERT INTO public\."event_activity_log"|public\."leave_event"/;
function events(withMigrations: boolean) {
  it("asking to join says what is stored, and the host hears of a request once", async () => {
    for (const path of ["requests", "join-request"]) {
      const t = joinRequest();
      exec(`UPDATE events SET visibility='invite_only' WHERE id='${t.e}'; DELETE FROM event_join_requests WHERE event_id='${t.e}'; UPDATE profiles SET expo_push_token='ExponentPushToken[${t.host}]' WHERE id='${t.host}'`);
      const ask = () => call(t.guest, "POST", `/events/${t.e}/${path}`, { message: "please" });
      const heard = (n: number) => counted(() => pushed.filter((p) => p.includes(t.host) && p.includes("event_join_request")).length, n);
      const twice = await Promise.all([ask(), ask()]);
      for (const r of [...twice, await ask()]) assert.deepEqual([r.status, r.body.status], [201, "pending"], got(r));
      await heard(1);
      for (const [answer, words] of [["denied", /declined/], ["approved", /approved/]] as const) {
        exec(`UPDATE event_join_requests SET status='${answer}',reviewed_by='${t.host}',reviewed_at=now() WHERE event_id='${t.e}'`);
        const again = await ask();
        assert.deepEqual([again.status, again.body.error], [409, "conflict"], got(again));
        assert.match(again.body.message, words);
        assert.equal(t.stored().request, answer, "the answer of the host stands");
      }
      await heard(1);
      const [late] = await during(/SELECT .*FROM public\."event_join_requests"/s, ask, async () => exec(`DELETE FROM event_join_requests WHERE event_id='${t.e}'`));
      assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late)); // withdrawn on another phone in between: nothing is said to be waiting
    }
  });
  it("an approval does not override a denial that was already sent", async () => {
    const t = joinRequest();
    assert.equal((await t.answer(t.cohost, "deny")).status, 200);
    const late = await t.answer(t.host, "approve");
    assert.deepEqual(t.stored(), { request: "denied", seat: null });
    assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
    const t2 = joinRequest();
    const [meets, denied] = await during(wrote("event_join_requests"), () => t2.answer(t2.host, "approve"), () => t2.answer(t2.cohost, "deny"));
    assert.equal(denied.status, 200);
    assert.deepEqual(t2.stored(), { request: "denied", seat: null });
    assert.equal(meets.status, 409, got(meets));
  });
  it("somebody who left is not put back by a second approval, and one who is still going stays so", async () => {
    const t = joinRequest();
    assert.equal((await t.answer(t.host, "approve")).status, 200);
    const again = await t.answer(t.cohost, "approve");
    assert.deepEqual([again.status, again.body.action, again.body.userId], [200, "approve", t.guest], got(again));
    assert.deepEqual(t.stored(), { request: "approved", seat: "going" });
    assert.equal((await call(t.guest, "POST", `/events/${t.e}/leave`)).status, 200);
    const late = await t.answer(t.cohost, "approve");
    assert.deepEqual(t.stored(), { request: "approved", seat: null });
    assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
    assert.match(late.body.message, /left/);
  });
  it("a repeated approval of somebody on the waitlist says so again", async () => {
    const t = joinRequest(1);
    exec(`INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${t.e}','${t.host}','going')`);
    const first = await t.answer(t.host, "approve"), again = await t.answer(t.cohost, "approve");
    assert.deepEqual([first.status, first.body.status, again.status, again.body.status], [200, "waitlisted", 200, "waitlisted"], got(again));
  });
  it("an approval that stopped halfway is finished by the same approval again, and the guest is told once", async () => {
    const going = joinRequest();
    going.token();
    assert.equal((await refusing(SEATS, 1, () => going.answer(going.host, "approve"))).status, 500);
    assert.deepEqual(going.stored(), { request: "approved", seat: null });
    await going.told(0);
    const again = await going.answer(going.host, "approve");
    assert.deepEqual([again.status, again.body.action, going.stored().seat], [200, "approve", "going"], got(again));
    await going.told(1);
    assert.equal((await going.answer(going.cohost, "approve")).status, 200);
    await going.told(1);

    const queue = joinRequest(1);
    queue.fill();
    assert.equal((await refusing(QUEUES, 1, () => queue.answer(queue.host, "approve"))).status, 503);
    const queued = await queue.answer(queue.host, "approve");
    assert.deepEqual([queued.status, queued.body.status, queue.queued()], [200, "waitlisted", 1], got(queued));

    const uncounted = joinRequest(3);
    assert.equal((await refusing(/FROM public\."event_rsvps"/, 9 /* a read is tried again by the client */, () => uncounted.answer(uncounted.host, "approve"))).status, 503);
    const seated = await uncounted.answer(uncounted.host, "approve");
    assert.deepEqual([seated.status, uncounted.stored().seat], [200, "going"], got(seated));
  });
  it("a double tap on Approve seats once, tells once, and nobody is told that the guest left", async () => {
    const t = joinRequest();
    t.token();
    const [slow, quick] = await during(SEATS, () => t.answer(t.host, "approve"), () => t.answer(t.cohost, "approve"));
    assert.deepEqual([quick.status, slow.status, t.stored().seat], [200, 200, "going"], `${got(quick)} ${got(slow)}`);
    await t.told(1);
    const last = joinRequest(1); // the only seat: the first approval fills it while the second one counts
    const [counts, seats] = await during(SEATS, () => last.answer(last.host, "approve"), () => last.answer(last.cohost, "approve"));
    assert.deepEqual([seats.status, counts.status, counts.body.status, last.stored().seat, last.queued()], [200, 200, undefined, "going", 0], got(counts));
    const queue = joinRequest(1);
    queue.fill();
    const [late, first] = await during(QUEUES, () => queue.answer(queue.host, "approve"), () => queue.answer(queue.cohost, "approve"));
    assert.deepEqual([first.body.status, late.status, late.body.status, queue.queued()], ["waitlisted", 200, "waitlisted", 1], got(late));
    const halfway = joinRequest(); // the second approval looks at what happened just as the first one is finished: that is no guest who left
    assert.equal((await refusing(SEATS, 1, () => halfway.answer(halfway.host, "approve"))).status, 500);
    const [looks, ends] = await during(/FROM public\."event_activity_log".*targetUserId/s, () => halfway.answer(halfway.cohost, "approve"), () => halfway.answer(halfway.host, "approve"));
    assert.deepEqual([ends.status, looks.status, halfway.stored().seat], [200, 200, "going"], got(looks));
    for (let i = 0; i < 10; i += 1) {
      const free = joinRequest(), both = await Promise.all([free.answer(free.host, "approve"), free.answer(free.cohost, "approve")]);
      assert.deepEqual([...both.map((a) => a.status), free.stored().seat], [200, 200, "going"], both.map(got).join(" "));
    }
  });
  it("somebody who was approved while the event was full is seated by an approval after there are more seats", async () => {
    const t = joinRequest(1);
    t.fill();
    exec(`UPDATE events SET waitlist_enabled=false WHERE id='${t.e}'`);
    const full = await t.answer(t.host, "approve");
    assert.deepEqual([full.status, full.body.status], [200, "approved_pending_capacity"], got(full));
    const still = await t.answer(t.host, "approve");
    assert.deepEqual([still.status, still.body.status], [200, "approved_pending_capacity"], got(still));
    exec(`UPDATE events SET max_attendees=5 WHERE id='${t.e}'`);
    const more = await t.answer(t.host, "approve");
    assert.deepEqual([more.status, t.stored().seat], [200, "going"], got(more));
  });
  it("whoever gave up the place in the queue, answered otherwise or was removed since is not put back", async () => {
    const queue = joinRequest(1);
    queue.fill();
    assert.equal((await queue.answer(queue.host, "approve")).body.status, "waitlisted");
    assert.equal((await call(queue.guest, "DELETE", `/events/${queue.e}/waitlist`)).status, 200);
    const answered = joinRequest();
    assert.equal((await answered.answer(answered.host, "approve")).status, 200);
    assert.equal((await call(answered.guest, "POST", `/events/${answered.e}/rsvp`, { status: "cant_go" })).status, 200);
    const removed = joinRequest();
    assert.equal((await removed.answer(removed.host, "approve")).status, 200);
    assert.equal((await call(removed.host, "DELETE", `/events/${removed.e}/attendees/${removed.guest}`)).status, 200);
    // The record of the approval itself could not be stored (since 4470 it comes with the seat, so here it is taken away): the record of the leaving is enough.
    const unrecorded = joinRequest(), approve = () => unrecorded.answer(unrecorded.host, "approve");
    assert.equal((withMigrations ? await approve() : await refusing(/INSERT INTO public\."event_activity_log"/, 2, approve)).status, 200);
    exec(`DELETE FROM event_activity_log WHERE event_id='${unrecorded.e}'`);
    assert.equal((await call(unrecorded.guest, "POST", `/events/${unrecorded.e}/leave`)).status, 200);
    for (const [t, seat] of [[queue, null], [answered, "cant_go"], [removed, null], [unrecorded, null]] as const) {
      const late = await t.answer(t.cohost, "approve");
      assert.deepEqual([late.status, late.body.error, t.stored().seat, t.queued()], [409, "invalid_state_transition", seat, 0], got(late));
    }
    // Who asks again is approved again, and that approval can be finished like any other.
    exec(`UPDATE event_join_requests SET status='pending',reviewed_at=NULL WHERE event_id='${unrecorded.e}'`);
    assert.equal((await refusing(SEATS, 1, () => unrecorded.answer(unrecorded.host, "approve"))).status, 500);
    assert.equal((await unrecorded.answer(unrecorded.host, "approve")).status, 200);
    assert.equal(unrecorded.stored().seat, "going");
  });
  const byRequest = async (t: ReturnType<typeof joinRequest>, who: string) => call(who, "POST", `/events/${t.e}/join-requests/${scalar(`SELECT id FROM event_join_requests WHERE event_id='${t.e}'`)}/approve`);
  const approvals = [["PATCH /requests/:userId", (t: ReturnType<typeof joinRequest>, who: string) => t.answer(who, "approve")], ["POST /join-requests/:id/approve", byRequest]] as const;
  for (const [door, approve] of approvals) {
    it(`an approval under way does not turn a guest's newer "can't go" into a seat, and an older "maybe" becomes one (${door})`, async () => {
      const t = joinRequest();
      t.token();
      const [late, said] = await during(SEATS, () => approve(t, t.host), () => call(t.guest, "POST", `/events/${t.e}/rsvp`, { status: "cant_go" }));
      assert.equal(said.status, 200, got(said));
      assert.deepEqual(t.stored(), { request: "approved", seat: "cant_go" });
      assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
      await t.told(0);
      const maybe = joinRequest();
      exec(`INSERT INTO event_rsvps(event_id,user_id,status,updated_at) VALUES('${maybe.e}','${maybe.guest}','maybe',now()-interval '1 day')`);
      assert.equal((await approve(maybe, maybe.host)).status, 200);
      assert.deepEqual(maybe.stored(), { request: "approved", seat: "going" });
    });
  }
  it("an approval that stopped halfway is finished by the same request number too, and the guest is told once", async () => {
    const t = joinRequest();
    t.token();
    assert.equal((await refusing(SEATS, 1, () => byRequest(t, t.host))).status, 500);
    assert.deepEqual(t.stored(), { request: "approved", seat: null });
    for (const who of [t.host, t.cohost]) {
      const again = await byRequest(t, who);
      assert.deepEqual([again.status, again.body.status, t.stored().seat], [200, "approved", "going"], got(again));
      await t.told(1);
    }
    const queue = joinRequest(1);
    queue.fill();
    assert.equal((await refusing(QUEUES, 1, () => byRequest(queue, queue.host))).status, 503);
    for (let i = 0; i < 2; i += 1) {
      const queued = await byRequest(queue, queue.host);
      assert.deepEqual([queued.status, queued.body.status, queue.queued()], [200, "waitlisted", 1], got(queued));
    }
    assert.equal(scalar(`SELECT waitlist_count FROM events WHERE id='${queue.e}'`), "1");
    const denied = joinRequest();
    await denied.answer(denied.host, "deny");
    assert.equal((await byRequest(denied, denied.host)).status, 400);
    assert.deepEqual(denied.stored(), { request: "denied", seat: null });
    const both = joinRequest();
    both.token();
    const [late, first] = await during(wrote("event_join_requests"), () => byRequest(both, both.host), () => byRequest(both, both.cohost));
    assert.deepEqual([first.status, late.status, both.stored().seat], [200, 200, "going"], got(late));
    await both.told(1);
  });
  /** The guest joins the queue of the full event and gives the place up again. */
  const inAndOut = async (t: ReturnType<typeof joinRequest>) => {
    exec(`UPDATE events SET state='full' WHERE id='${t.e}'`);
    const joined = await call(t.guest, "POST", `/events/${t.e}/waitlist`), waited = t.queued();
    assert.deepEqual([joined.status < 300, waited, (await call(t.guest, "DELETE", `/events/${t.e}/waitlist`)).status, t.queued()], [true, 1, 200, 0], got(joined));
  };
  it("whoever joined the queue alone and left it is not put back into it by an approval afterwards", async () => {
    for (const [, approve] of approvals) {
      const t = joinRequest(1);
      t.fill();
      assert.equal((await refusing(QUEUES, 1, () => approve(t, t.host))).status, 503);
      await inAndOut(t);
      const late = await approve(t, t.cohost);
      assert.deepEqual([late.status, late.body.error, t.queued()], [409, "invalid_state_transition", 0], got(late));
    }
  });
  if (withMigrations) {
    for (const [door, method, path] of [["POST /leave", "POST", "leave"], ["DELETE /rsvp", "DELETE", "rsvp"]] as const) {
      it(`leaving is one step: an approval that runs beside it does not bring the guest back (${door})`, async () => {
        const t = joinRequest();
        t.token();
        assert.equal((await refusing(SEATS, 1, () => t.answer(t.host, "approve"))).status, 500);
        assert.equal((await call(t.guest, "POST", `/events/${t.e}/rsvp`, { status: "going" })).status, 200);
        const [left] = await during(LEAVES, () => call(t.guest, method, `/events/${t.e}/${path}`), () => t.answer(t.cohost, "approve"));
        assert.equal(left.status, 200, got(left));
        assert.deepEqual(t.stored(), { request: "approved", seat: null });
        assert.equal(scalar(`SELECT count(*) FROM event_activity_log WHERE event_id='${t.e}' AND action='left' AND actor_id='${t.guest}'`), "1");
        assert.equal((await t.answer(t.host, "approve")).status, 409);
        await t.told(0);
      });
    }
    for (const [door, approve] of approvals) {
      it(`a guest who left the queue while the approval was under way stays out of it (${door})`, async () => {
        const t = joinRequest(1);
        t.fill();
        const [late] = await during(QUEUES, () => approve(t, t.host), () => inAndOut(t));
        assert.equal(t.queued(), 0);
        assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
      });
    }
    it("a guest who got the seat by one approval and left is not put back by another one that was under way", async () => {
      const t = joinRequest();
      t.token();
      assert.equal((await refusing(SEATS, 1, () => t.answer(t.host, "approve"))).status, 500);
      const [late, left] = await during(SEATS, () => t.answer(t.cohost, "approve"), async () => {
        assert.equal((await t.answer(t.host, "approve")).status, 200);
        assert.equal(t.stored().seat, "going");
        return call(t.guest, "POST", `/events/${t.e}/leave`);
      });
      assert.equal(left.status, 200, got(left));
      assert.deepEqual(t.stored(), { request: "approved", seat: null });
      assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
      await t.told(1);
    });
    for (const [door, approve] of approvals) {
      it(`a guest who joined and left while the approval was under way stays away (${door})`, async () => {
        const t = joinRequest();
        t.token();
        const [late] = await during(SEATS, () => approve(t, t.host), async () => {
          assert.equal((await call(t.guest, "POST", `/events/${t.e}/rsvp`, { status: "going" })).status, 200);
          assert.equal((await call(t.guest, "POST", `/events/${t.e}/leave`)).status, 200);
        });
        assert.deepEqual(t.stored(), { request: "approved", seat: null });
        assert.equal(late.status, 409, got(late));
        await t.told(0);
      });
    }
  }
  it("a share link for one use is used once, and uses at once are both counted", async () => {
    const t = joinRequest(), viewer = person("lateviewer"), other = person("lateviewer");
    const link = (max: number | null) => { const token = randomUUID(); exec(`INSERT INTO event_share_links(event_id,creator_id,token,max_uses) VALUES('${t.e}','${t.host}','${token}',${max})`); return token; };
    const see = (who: string, token: string) => call(who, "GET", `/events/share-link/${token}/preview`);
    const used = (token: string) => Number(scalar(`SELECT use_count FROM event_share_links WHERE token='${token}'`));
    const single = link(1), many = link(null);
    const [late, first] = await during(/UPDATE public\."event_share_links"|count_event_share_link_use/, () => see(viewer, single), () => see(other, single));
    assert.deepEqual([first.status, late.status, used(single)], [200, 404, 1], got(late));
    const [a, b] = await during(/UPDATE public\."event_share_links"|count_event_share_link_use/, () => see(viewer, many), () => see(other, many));
    assert.deepEqual([a.status, b.status, used(many)], [200, 200, 2]);
    const viewers = Array.from({ length: 50 }, () => person("lateviewer")), busyLink = link(1000), few = link(20);
    const opened = await Promise.all(viewers.map((who) => see(who, busyLink)));
    assert.deepEqual([opened.filter((r) => r.status === 200).length, used(busyLink)], [50, 50], got(opened.find((r) => r.status !== 200) ?? opened[0]!));
    const shared = await Promise.all(viewers.map((who) => see(who, few)));
    assert.deepEqual([shared.filter((r) => r.status === 200).length, shared.filter((r) => r.status === 404).length, used(few)], [20, 30, 20]);
  });
}

// ── Trips ────────────────────────────────────────────────────────────────────

function trip(status = "planning") {
  const t = randomUUID(), owner = person("lateowner");
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${t}','${owner}','Rome','Rome','${status}')`);
  return { t, owner, say: (word: string) => call(owner, "POST", `/trips/${t}/${word}`), status: () => scalar(`SELECT status FROM trips WHERE id='${t}'`) };
}
/** Runs `what` with a switch on or off, and leaves the switch as the database had it. */
async function switched(flag: string, on: boolean, what: () => Promise<void>): Promise<void> {
  const before = scalar(`SELECT enabled FROM feature_flags WHERE flag='${flag}'`), set = (v: unknown) => { exec(`UPDATE feature_flags SET enabled=${v} WHERE flag='${flag}'`); invalidateFlagsCache(); };
  assert.ok(before, `${flag} is not in the database`);
  try { set(on); await what(); } finally { set(before.startsWith("t")); }
}
const kernel = (on: boolean) => exec(`UPDATE feature_flags SET enabled=${on} WHERE flag='trip_kernel_enabled'`);
const command = (who: string, t: string, type: string, payload: Row) => call(who, "POST", `/trips/${t}/commands`, { type, payload, idempotency_key: randomUUID() });

function trips() {
  // With the kernel on, the trip is changed by one function, which reads the state again under its lock.
  for (const on of [false, true]) {
    const by = on ? /public\."trip_kernel_execute"/ : wrote("trips"), way = on ? ", with the kernel" : ", without the kernel";
    it(`a cancelled trip is not completed by an answer that comes later, nor a completed one cancelled into${way}`, () => switched("trip_kernel_enabled", on, async () => {
      const a = trip("active");
      const [late, first] = await during(by, () => a.say("complete"), () => a.say("cancel"));
      assert.equal(first.status, 200, got(first));
      assert.equal(a.status(), "cancelled");
      assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
      const b = trip("active");
      const [cancel, archive] = await during(by, () => b.say("cancel"), () => b.say("archive"));
      assert.deepEqual([archive.status, b.status(), cancel.status], [200, "archived", 409], got(cancel));
      const c = trip("active");
      const [slow, quick] = await during(by, () => c.say("archive"), () => c.say("cancel"));
      // A cancelled trip may be archived. The kernel does that in one step; the other path asks for a second look first.
      assert.deepEqual([quick.status, c.status(), slow.status], on ? [200, "archived", 200] : [200, "cancelled", 409], got(slow));
      const d = trip("active");
      const [stop, done] = await during(by, () => d.say("cancel"), () => d.say("complete"));
      assert.deepEqual([done.status, d.status(), stop.status, stop.body.error], [200, "completed", 409, "invalid_state_transition"], got(stop));
    }));
    it(`the same answer twice at once is one answer: 200 for both and one entry in the trip's log${way}`, () => switched("trip_kernel_enabled", on, async () => {
      for (const [word, state] of [["cancel", "cancelled"], ["complete", "completed"], ["archive", "archived"]] as const) {
        const a = trip("active");
        const [late, first] = await during(by, () => a.say(word), () => a.say(word));
        assert.deepEqual([first.status, late.status, late.body.status, a.status()], [200, 200, state, state], got(late));
        assert.equal(late.body.idempotent, true, word);
        assert.equal(Number(scalar(`SELECT count(*) FROM trip_activity_log WHERE trip_id='${a.t}' AND event_type='trip_${state}'`)), 1, word);
        if (on) assert.equal(Number(scalar(`SELECT count(*) FROM trip_events WHERE trip_id='${a.t}' AND type='trip.trip_${state}'`)), 1, `${word}: one event`);
      }
    }));
  }
  it("the same answer to an invitation again, because its reply was lost or both are under way, is confirmed, with the kernel and without it", async () => {
    try {
      for (const on of [false, true]) for (const word of ["accept", "decline"]) for (const atOnce of [false, true]) {
        kernel(on);
        const way = `kernel ${on}, ${word}, ${atOnce ? "at once" : "later"}`, a = trip(), guest = person("lateguest");
        const invited = await call(a.owner, "POST", `/trips/${a.t}/invite`, { userId: guest });
        assert.equal(invited.status, 201, `${way}: ${got(invited)}`);
        const { items } = (await call(guest, "GET", "/me/requests")).body, seen = items.find((i: Row) => i.type === "trip_invite" && i.id === a.t);
        // As the app sends it: the same key for the same answer to the same invitation.
        const answer = () => call(guest, "POST", `/trips/${a.t}/${word}-invite`, {}, { "x-trip-invitation-revision": seen.invitationRevision, "idempotency-key": `invitation-${word}-${seen.invitationRevision}` });
        const [one, two] = atOnce ? await during(/trip_invitation_response_once/, answer, answer) : [await answer(), await answer()];
        assert.deepEqual([one.status, two.status], [200, 200], `${way}: ${got(one)} / ${got(two)}`);
        assert.equal(scalar(`SELECT count(*) FROM trip_members WHERE trip_id='${a.t}' AND user_id='${guest}' AND status='accepted'`), word === "accept" ? "1" : "0", way);
      }
    } finally { kernel(false); }
  });
}

function links(withMigrations: boolean) {
  const invite = (ends = "now()+interval '1 day'") => {
    const a = trip(), id = randomUUID(), token = randomUUID(), guest = person("latejoiner");
    exec(`INSERT INTO trip_invite_links(id,trip_id,token,created_by,expires_at) VALUES('${id}','${a.t}','${token}','${a.owner}',${ends})`);
    return { ...a, id, guest, join: () => call(guest, "POST", `/trips/invite-link/${token}/accept`), revoke: () => call(a.owner, "DELETE", `/trips/${a.t}/invite-link/${id}`),
      stored: () => one<Row>(`SELECT use_count AS uses,(SELECT status::text FROM trip_members WHERE trip_id='${a.t}' AND user_id='${guest}') AS member,
        (SELECT count(*)::int FROM trip_invite_link_attempts WHERE link_id='${id}') AS claims FROM trip_invite_links WHERE id='${id}'`) };
  };
  it("a link still lets somebody in once, also with both migrations", async () => {
    const a = invite();
    assert.equal((await a.join()).status, 201);
    assert.deepEqual([a.stored().member, a.stored().uses], ["accepted", 1]);
  });
  for (const on of [false, true]) {
    const word = `(Trip Kernel ${on ? "on" : "off"})`, row = on ? /trip_kernel_execute/ : /INSERT INTO public\."trip_members"/;
    const twice = async (at: RegExp, limits: string) => {
      const a = invite();
      exec(limits.replace(/LINK/g, `'${a.id}'`).replace(/TRIP/g, `'${a.t}'`));
      kernel(on);
      try {
        const [late, first] = await during(at, a.join, a.join);
        assert.deepEqual([first.status, first.body.status, late.status, late.body.status], [201, "joined", 200, "already_member"], `${got(first)} ${got(late)}`);
        assert.deepEqual(a.stored(), { uses: 1, member: "accepted", claims: 0 });
        const other = await call(person("latejoiner"), "POST", `/trips/invite-link/${scalar(`SELECT token FROM trip_invite_links WHERE id='${a.id}'`)}/accept`);
        return other;
      } finally { kernel(false); }
    };
    it(`a double tap on a link for one person uses it once, and nobody else gets in ${word}`, async () => {
      const other = await twice(row, "UPDATE trip_invite_links SET max_uses=1 WHERE id=LINK");
      assert.deepEqual([other.status, other.body.error], [410, "gone"], got(other));
    });
    it(`the second tap is one use as well when it claims a place of its own, or takes the last place on the trip ${word}`, async () => {
      assert.equal((await twice(/claim_invite_link_slot_for_user/, "UPDATE trip_invite_links SET max_uses=2 WHERE id=LINK")).status, 201);
      assert.equal((await twice(row, "UPDATE trips SET max_members=2 WHERE id=TRIP")).status, 410);
    });
  }
  if (!withMigrations) return;
  for (const on of [false, true]) {
    it(`nobody joins by a link that was revoked, or ran out, while they were joining (Trip Kernel ${on ? "on" : "off"})`, async () => {
      kernel(on);
      try {
        for (const [ends, words] of [["revoked", /has been revoked/], ["expired", /has expired/]] as const) {
          for (const at of [/claim_invite_link_slot_for_user/, on ? /trip_kernel_execute/ : /INSERT INTO public\."trip_members"/]) {
            const a = invite();
            const end = async () => ends === "revoked" ? assert.equal((await a.revoke()).status, 204)
              : exec(`UPDATE trip_invite_links SET expires_at=now()-interval '1 second' WHERE id='${a.id}'`);
            const [late] = await during(at, a.join, end as () => Promise<void>);
            assert.deepEqual(a.stored(), { uses: 0, member: null, claims: 0 }, `${ends} before ${at}: ${got(late)}`);
            assert.deepEqual([late.status, late.body.error], [410, "gone"], got(late));
            assert.match(late.body.message, words);
          }
        }
      } finally { kernel(false); }
    });
  }
}

function proposals(withMigrations: boolean) {
  const proposal = async (ends: string | null) => {
    const a = trip();
    const made = await command(a.owner, a.t, "CREATE_PROPOSAL", { proposal_type: "add_plan", payload_json: { plan: { title: "Dinner", category: "food", day_date: "2027-03-01" } }, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    assert.equal(made.status, 200, got(made));
    const id = scalar(`SELECT id FROM trip_proposals WHERE trip_id='${a.t}'`)!;
    exec(`UPDATE trip_proposals SET expires_at=${ends} WHERE id='${id}'`);
    return { ...a, id, say: (type: string, more: Row = {}) => command(a.owner, a.t, type, { proposal_id: id, ...more }),
      stored: () => one<Row>(`SELECT status,(SELECT count(*)::int FROM trip_plan_items WHERE trip_id='${a.t}') AS plans,(SELECT count(*)::int FROM trip_proposal_votes WHERE proposal_id='${id}') AS votes FROM trip_proposals WHERE id='${id}'`) };
  };
  before(() => kernel(true));
  after(() => kernel(false));
  it("a proposal whose time is over is shown as expired and is not among the choices", async () => {
    const a = await proposal("now()-interval '1 minute'");
    const seen = await call(a.owner, "GET", `/trips/${a.t}/decisions`);
    assert.equal(seen.status, 200, got(seen));
    assert.equal(seen.body.proposals[0].status, "expired");
    const b = await proposal("NULL");
    assert.equal((await call(b.owner, "GET", `/trips/${b.t}/decisions`)).body.proposals[0].status, "pending");
  });
  it("the list says what a vote would say, also when the server's clock is wrong", async () => {
    const open = await proposal("now()+interval '2 minutes'"), over = await proposal("now()-interval '2 minutes'"), RealDate = Date;
    const shown = async (a: typeof open) => (await call(a.owner, "GET", `/trips/${a.t}/decisions`)).body.proposals[0].status;
    for (const wrong of [300_000, -300_000]) {
      globalThis.Date = class extends RealDate {
        constructor(...given: any[]) { if (given.length > 0) super(...(given as [any])); else super(RealDate.now() + wrong); }
        static override now() { return RealDate.now() + wrong; }
      } as DateConstructor;
      try { assert.deepEqual([await shown(open), await shown(over)], ["pending", "expired"], `${wrong} ms`); } finally { globalThis.Date = RealDate; }
    }
  });
  it("a proposal that is still open takes a vote and is accepted", async () => {
    for (const ends of ["NULL", "now()+interval '1 hour'"]) {
      const a = await proposal(ends);
      assert.equal((await a.say("VOTE_ON_PROPOSAL", { vote: "yes" })).status, 200);
      assert.equal((await a.say("ACCEPT_PROPOSAL")).status, 200);
      assert.deepEqual(a.stored(), { status: "accepted", plans: 1, votes: 1 });
    }
  });
  if (!withMigrations) return;
  it("after its time it takes no vote and is not accepted, and it can still be put away", async () => {
    const a = await proposal("now()-interval '1 minute'");
    for (const answer of [await a.say("VOTE_ON_PROPOSAL", { vote: "yes" }), await a.say("ACCEPT_PROPOSAL")]) {
      assert.deepEqual([answer.status, answer.body.reason, answer.body.detail], [409, "TRIP_PROPOSAL_NOT_PENDING", "expired"], got(answer));
    }
    assert.deepEqual(a.stored(), { status: "pending", plans: 0, votes: 0 });
    assert.equal((await a.say("REJECT_PROPOSAL")).status, 200);
    assert.equal(a.stored().status, "rejected");
  });
}

// ── Reservations and Autopilot ───────────────────────────────────────────────

function bookings() {
  const booking = (status = "pending_confirm") => {
    const a = trip(), id = randomUUID();
    exec(`INSERT INTO trip_reservations(id,trip_id,user_id,type,title,status) VALUES('${id}','${a.t}','${a.owner}','stay','Hotel Roma','${status}')`);
    return { ...a, id, answer: (word: string, body: Row = {}) => call(a.owner, "POST", `/trips/${a.t}/reservations/${id}/${word}`, body), stored: () => scalar(`SELECT status FROM trip_reservations WHERE id='${id}'`) };
  };
  it("a booking that was dismissed is not confirmed by the other answer, nor the other way round", async () => {
    const a = booking();
    const [late, first] = await during(wrote("trip_reservations"), () => a.answer("confirm"), () => a.answer("dismiss"));
    assert.deepEqual([first.status, a.stored()], [200, "dismissed"]);
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    const b = booking();
    const [dismiss, confirm] = await during(wrote("trip_reservations"), () => b.answer("dismiss"), () => b.answer("confirm"));
    assert.deepEqual([confirm.status, b.stored()], [200, "confirmed"]);
    assert.deepEqual([dismiss.status, dismiss.body.error], [409, "conflict"], got(dismiss));
  });
  it("the same answer twice is one answer, and somebody may still change their mind", async () => {
    const a = booking();
    const [late, first] = await during(wrote("trip_reservations"), () => a.answer("confirm", { addToPlan: true }), () => a.answer("confirm", { addToPlan: true }));
    assert.deepEqual([first.status, late.status, a.stored()], [200, 200, "confirmed"], got(late));
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${a.t}'`), "1");
    const b = booking();
    const [again, once] = await during(wrote("trip_reservations"), () => b.answer("dismiss"), () => b.answer("dismiss"));
    assert.deepEqual([once.status, again.status, again.body.reservation?.status], [200, 200, "dismissed"], got(again));
    assert.equal((await b.answer("confirm")).status, 200);
    assert.equal((await b.answer("dismiss")).status, 200);
  });
  it("a booking confirmed three times at once is on the plan once, and nobody is told of an error", async () => {
    for (const on of [false, true]) {
      kernel(on);
      try {
        for (let i = 0; i < 5; i += 1) {
          const a = booking(), all = await Promise.all([1, 2, 3].map(() => a.answer("confirm", { addToPlan: true })));
          assert.deepEqual(all.map((r) => [r.status, !!r.body.planItem?.id]), [1, 2, 3].map(() => [200, true]), `kernel ${on}: ${all.map(got).join(" ")}`);
          assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${a.t}'`), "1");
        }
      } finally { kernel(false); }
    }
  });
}
function autopilot() {
  const suggestion = () => {
    const a = trip(), item = randomUUID(), id = randomUUID();
    const at = (h: number) => `2027-03-01T${h}:00:00+00:00`;
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date,starts_at,ends_at,lock_type) VALUES('${item}','${a.t}','${a.owner}','Museum','activity','confirmed','manual','2027-03-01','${at(10)}','${at(11)}','flexible');
      INSERT INTO trip_autopilot_settings(trip_id,user_id,enabled,allow_move_flexible,allow_move_optional) VALUES('${a.t}','${a.owner}',true,true,true);
      INSERT INTO trip_autopilot_proposals(id,trip_id,user_id,issue_type,reason,changes,dedupe_key) VALUES('${id}','${a.t}','${a.owner}','manual','Later is better',
        '${JSON.stringify([{ itemId: item, title: "Museum", before: { startsAt: at(10), endsAt: at(11) }, after: { startsAt: at(14), endsAt: at(15) } }])}','late:${id}')`);
    return { ...a, id, item, answer: (word: string) => call(a.owner, "POST", `/autopilot/proposals/${id}/${word}`),
      listed: async () => (await call(a.owner, "GET", `/trips/${a.t}/autopilot/proposals`)).body.proposals[0],
      /** Time goes by for a confirmation that was cut off. */
      later: () => exec(`UPDATE trip_autopilot_proposals SET resolved_at=resolved_at-interval '2 minutes' WHERE id='${id}'`),
      stored: () => one<Row>(`SELECT (SELECT status FROM trip_autopilot_proposals WHERE id='${id}') AS status,to_char(starts_at AT TIME ZONE 'UTC','HH24') AS starts FROM trip_plan_items WHERE id='${item}'`) };
  };
  before(() => kernel(true));
  after(() => kernel(false));
  it("a suggestion that is declined while it is being confirmed changes nothing, or the decline is told that it came too late", async () => {
    for (const at of [/FROM public\."trip_autopilot_settings"|UPDATE public\."trip_autopilot_proposals"/, /trip_kernel_execute/]) {
      const a = suggestion();
      const [confirm, decline] = await during(at, () => a.answer("confirm"), () => a.answer("decline"));
      const answers = `${confirm.status} ${got(confirm)} / ${decline.status} ${got(decline)}`;
      const s = a.stored();
      assert.deepEqual([confirm.status === 200, decline.status === 200], [s.status === "confirmed", s.status === "declined"], `${JSON.stringify(s)} ${answers}`);
      assert.equal(s.starts, s.status === "confirmed" ? "14" : "10", answers);
      assert.equal((confirm.status === 200 ? decline : confirm).body.error, "already_resolved", answers);
    }
  });
  it("a decline that meets a confirmation does not say declined for a plan that has moved", async () => {
    const a = suggestion();
    const [decline, confirm] = await during(wrote("trip_autopilot_proposals"), () => a.answer("decline"), () => a.answer("confirm"));
    assert.deepEqual([confirm.status, a.stored()], [200, { status: "confirmed", starts: "14" }], got(confirm));
    assert.deepEqual([decline.status, decline.body.error, decline.body.status], [409, "already_resolved", "confirmed"], got(decline));
  });
  it("without the kernel the suggestion is open again afterwards, and the same confirmation works later", async () => {
    const a = suggestion();
    kernel(false);
    try { const r = await a.answer("confirm"); assert.deepEqual([r.status, r.body.status], [503, "pending"], got(r)); } finally { kernel(true); }
    assert.deepEqual(a.stored(), { status: "pending", starts: "10" });
    assert.equal((await a.answer("confirm")).status, 200);
    assert.deepEqual(a.stored(), { status: "confirmed", starts: "14" });
  });
  /** The kernel is off, and nothing that is written about the suggestion after its start is stored. */
  const cutOff = async () => {
    const a = suggestion();
    kernel(false);
    try {
      let started = false;
      const at = { test: (sql: string) => { if (!wrote("trip_autopilot_proposals").test(sql)) return false; const before = started; started = true; return before; } } as RegExp;
      const r = await refusing(at, 9, () => a.answer("confirm"));
      assert.deepEqual([r.status, r.body.status], [503, "pending"], got(r));
    } finally { kernel(true); }
    assert.deepEqual(a.stored(), { status: "pending", starts: "10" }, "what the person is told is what is stored");
    assert.deepEqual([(await a.listed()).status, (await a.listed()).resolvedAt], ["pending", null]);
    return a;
  };
  it("a suggestion that was not carried out and could not be given back either is still open, and can be answered later", async () => {
    const a = await cutOff();
    for (const word of ["confirm", "decline"]) {
      const early = await a.answer(word);
      assert.deepEqual([early.status, early.body.error, early.body.status], [409, "already_resolved", "pending"], got(early));
    }
    a.later();
    const again = await a.answer("confirm");
    assert.deepEqual([again.status, a.stored()], [200, { status: "confirmed", starts: "14" }], got(again));
    const b = await cutOff();
    b.later();
    assert.equal((await b.answer("decline")).status, 200);
    assert.deepEqual(b.stored(), { status: "declined", starts: "10" });
  });
  it("a plan that has moved is not said to be declined, although the confirmation could not be stored", async () => {
    const moved = async () => {
      const a = suggestion();
      let started = false;
      const at = { test: (sql: string) => { if (!wrote("trip_autopilot_proposals").test(sql)) return false; const before = started; started = true; return before; } } as RegExp;
      const r = await refusing(at, 9, () => a.answer("confirm"));
      assert.deepEqual([r.status, r.body.status, a.stored()], [200, "confirmed", { status: "pending", starts: "14" }], got(r));
      a.later();
      return a;
    };
    const a = await moved(), late = await a.answer("decline");
    assert.deepEqual([late.status, late.body.error, late.body.status], [409, "already_resolved", "confirmed"], got(late));
    assert.deepEqual(a.stored(), { status: "confirmed", starts: "14" });
    const b = await moved(), again = await b.answer("confirm");
    assert.deepEqual([again.status, again.body.status, b.stored()], [200, "confirmed", { status: "confirmed", starts: "14" }], got(again));
  });
  it("a confirmation that lasts longer than it has the suggestion to itself: the record says what happened to the plan", async () => {
    for (const word of ["decline", "confirm"]) {
      const a = suggestion();
      const [slow, quick] = await during(/trip_kernel_execute/, () => a.answer("confirm"), () => { a.later(); return a.answer(word); });
      assert.deepEqual([slow.status, slow.body.status, quick.status, a.stored()], [200, "confirmed", 200, { status: "confirmed", starts: "14" }], `${word}: ${got(slow)} / ${got(quick)}`);
    }
    // The other one has it when the plan moves, and then finds that its reason is gone.
    const c = suggestion(), other = randomUUID();
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date,starts_at,ends_at) VALUES('${other}','${c.t}','${c.owner}','Lunch','activity','confirmed','manual','2027-03-01','2027-03-01T10:30:00+00','2027-03-01T11:30:00+00');
      UPDATE trip_autopilot_proposals SET issue_type='timing_conflict',dedupe_key='fix:timing:${c.item}:${other}' WHERE id='${c.id}'`);
    const proposal = one<any>(`SELECT * FROM trip_autopilot_proposals WHERE id='${c.id}'`);
    const [second, first] = await during(/FROM public\."trip_autopilot_settings"/, () => c.answer("confirm"), () => applyProposal(bridge.client, proposal));
    assert.deepEqual([first.applied, second.status, second.body.status, c.stored()], [1, 200, "confirmed", { status: "confirmed", starts: "14" }], got(second));
    // The other one moves the plan between the last look and the storing: "its reason is gone" would say that nothing was changed.
    const e = suggestion(), dinner = randomUUID(), dinnerAt = (h: number) => exec(`UPDATE trip_plan_items SET starts_at='2027-03-01T${h}:30:00+00',ends_at='2027-03-01T${h + 1}:30:00+00' WHERE id='${dinner}'`);
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date) VALUES('${dinner}','${e.t}','${e.owner}','Dinner','activity','confirmed','manual','2027-03-01');
      UPDATE trip_autopilot_proposals SET issue_type='timing_conflict',dedupe_key='fix:timing:${e.item}:${dinner}' WHERE id='${e.id}'`);
    dinnerAt(17);
    const [behind, ahead] = await during(/UPDATE public\."trip_autopilot_proposals".*expired/s, () => e.answer("confirm"), () => { dinnerAt(10); e.later(); return e.answer("confirm"); });
    assert.deepEqual([ahead.status, behind.status, behind.body.status, behind.body.applied, e.stored()], [200, 200, "confirmed", 1, { status: "confirmed", starts: "14" }], got(behind));
    // Nothing was moved, so the decline stands, and whoever confirmed is told so.
    const d = suggestion();
    const [late, declined] = await during(/FROM public\."trip_autopilot_settings"/, () => d.answer("confirm"), () => { d.later(); exec(`UPDATE trip_autopilot_settings SET allow_move_flexible=false WHERE trip_id='${d.t}'`); return d.answer("decline"); });
    assert.deepEqual([declined.status, d.stored()], [200, { status: "declined", starts: "10" }], got(declined));
    assert.deepEqual([late.status, late.body.error, late.body.status], [409, "already_resolved", "declined"], got(late));
  });
  it("a suggestion of which a part was carried out is not said to be declined", async () => {
    const a = suggestion(), lunch = randomUUID(), at = (h: number) => `2027-03-01T${h}:00:00+00:00`;
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date,starts_at,ends_at,lock_type) VALUES('${lunch}','${a.t}','${a.owner}','Lunch','activity','confirmed','manual','2027-03-01','${at(12)}','${at(13)}','flexible');
      UPDATE trip_autopilot_proposals SET changes=changes||'${JSON.stringify([{ itemId: lunch, title: "Lunch", before: { startsAt: at(12), endsAt: at(13) }, after: { startsAt: at(16), endsAt: at(17) } }])}'::jsonb WHERE id='${a.id}'`);
    let first = true;
    const secondOne = { test: (sql: string) => { if (!/trip_kernel_execute/.test(sql)) return false; const before = !first; first = false; return before; } } as RegExp;
    const part = await refusing(secondOne, 9, () => a.answer("confirm"));
    assert.deepEqual([part.status, part.body.status, part.body.applied, a.stored()], [503, "pending", 1, { status: "pending", starts: "14" }], got(part));
    const late = await a.answer("decline");
    assert.deepEqual([late.status, late.body.error, late.body.status, a.stored().status], [409, "already_resolved", "confirmed", "confirmed"], got(late));
  });
  it("a refusal once of what is stored about it changes nothing for the person, and an error in between leaves it open", async () => {
    const a = suggestion();
    kernel(false);
    try { await refusing(/UPDATE public\."trip_autopilot_proposals"[\s\S]*"resolved_at":null/, 1, () => a.answer("confirm")); } finally { kernel(true); }
    assert.equal((await a.answer("decline")).status, 200);
    assert.deepEqual(a.stored(), { status: "declined", starts: "10" });
    const b = suggestion();
    exec(`UPDATE trip_autopilot_proposals SET changes='[null]' WHERE id='${b.id}'`); // it cannot be read, and that is found out while it is carried out
    assert.equal((await b.answer("confirm")).status >= 500, true);
    assert.equal((await b.answer("decline")).status, 200);
    assert.deepEqual(b.stored(), { status: "declined", starts: "10" });
  });
}

// ── Phone codes ──────────────────────────────────────────────────────────────

function phone() {
  const challenge = (tried = 0) => {
    const who = person("latephone"), id = randomUUID(), code = "482913";
    exec(`INSERT INTO phone_verification_challenges(id,user_id,phone_e164,code_hash,attempts,max_attempts,expires_at) VALUES('${id}','${who}','+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}','${createHash("sha256").update(`${id}:${code}`).digest("hex")}',${tried},5,now()+interval '10 minutes')`);
    return { who, code, enter: (c: string) => call(who, "POST", "/me/phone/verify/confirm", { code: c }), tried: () => Number(scalar(`SELECT attempts FROM phone_verification_challenges WHERE id='${id}'`)),
      verified: () => scalar(`SELECT phone_verified_at IS NOT NULL FROM profiles WHERE id='${who}'`) === "t" };
  };
  it("wrong codes at once each count, and the last one allowed closes the code", async () => {
    const a = challenge();
    const [late, first] = await during(wrote("phone_verification_challenges"), () => a.enter("111111"), () => a.enter("222222"));
    assert.equal(a.tried(), 2, `${got(first)} ${got(late)}`);
    assert.deepEqual([first.body.attemptsRemaining, late.body.attemptsRemaining], [4, 3]);
    const b = challenge(4);
    const [over, one] = await during(wrote("phone_verification_challenges"), () => b.enter("111111"), () => b.enter("222222"));
    assert.deepEqual([one.body.error, over.body.error, b.tried()], ["too_many_attempts", "too_many_attempts", 5], `${got(one)} ${got(over)}`);
    const after5 = await b.enter(b.code);
    assert.deepEqual([after5.body.error, b.verified()], ["too_many_attempts", false]);
  });
  it("the right code still works, also as the last one allowed", async () => {
    for (const tried of [0, 4]) { const a = challenge(tried), r = await a.enter(a.code); assert.deepEqual([r.status, a.verified()], [200, true], got(r)); }
  });
  it("the right code sent twice is right twice, also when the second one finds it used", async () => {
    const a = challenge();
    const [late, first] = await during(wrote("phone_verification_challenges"), () => a.enter(a.code), () => a.enter(a.code));
    assert.deepEqual([first.status, late.status, a.verified()], [200, 200, true], got(late));
    const b = challenge();
    const [wrong] = await during(wrote("phone_verification_challenges"), () => b.enter("111111"), () => b.enter(b.code));
    assert.deepEqual([wrong.body.error, b.verified()], ["no_challenge", true], got(wrong));
  });
  it("a right code on the last try is not lost when it could not be stored", async () => {
    const a = challenge(4);
    const first = await refusing(wrote("profiles"), 1, () => a.enter(a.code));
    assert.deepEqual([first.status === 200, a.verified(), a.tried()], [false, false, 4], got(first));
    const again = await a.enter(a.code);
    assert.deepEqual([again.status, a.verified()], [200, true], got(again));
  });
  it("a right code that is sent beside the last wrong one is not looked at", async () => {
    const a = challenge(4);
    const [right] = await during(/UPDATE public\."(phone_verification_challenges|profiles)"/, () => a.enter(a.code), () => a.enter("111111"));
    assert.deepEqual([right.body.error, a.verified()], ["too_many_attempts", false], got(right));
  });
}

// ── A Buddy's own page and the administrator ─────────────────────────────────

function buddy(status = "active", adminStatus = "active") {
  const user = person("latebuddy"), id = randomUUID();
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,display_name,bio,city,country,status,admin_status,hourly_rate_usd,verified,verification_status,categories,languages,cover_photo_url,preferred_meetup_zones,availability_blocks,policy_accepted,safety_acknowledged_at,boundaries_acknowledged_at)
      VALUES('${id}','${user}','Synthetic Buddy','A synthetic person who shows the old town on foot.','Miami','US','${status}','${adminStatus}',40,true,'verified',ARRAY['local_guide'],ARRAY['en'],'https://photo.invalid/a.jpg',ARRAY['Center'],'["mon"]'::jsonb,true,now(),now());
    INSERT INTO buddy_services(buddy_id,title,category,is_active) VALUES('${id}','Walk','local_guide',true)`);
  const trained = () => exec(`WITH a AS (INSERT INTO rent_buddy_applications(user_id,city,status,categories,languages) VALUES('${user}','Miami','pending',ARRAY['local_guide'],ARRAY['en']) RETURNING id)
    INSERT INTO rent_buddy_training_checklist(application_id,user_id,item_key,completed) SELECT a.id,'${user}','item_'||n,true FROM a,generate_series(1,12) n`);
  return { user, id, trained, self: (word: string) => call(user, "POST", `/rent-a-buddy/me/profile/${word}`, {}),
    admin: (word: string, who = admin) => call(who, "POST", `/rent-a-buddy/admin/buddies/${id}/${word}`, { reason: "synthetic" }),
    stored: () => Object.values(one<Row>(`SELECT status::text,admin_status::text FROM rent_buddy_profiles WHERE id='${id}'`)),
    told: (n: number) => counted(() => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${user}'`)), n) };
}
const SUSPENDED = ["suspended", "disabled"];
function buddies() {
  for (const [word, status, state] of [["pause", "active", "active"], ["resume", "paused", "active"], ["submit", "paused", "active"]] as const) {
    it(`${word} does not lift a suspension that came in between`, async () => {
      const b = buddy(status, state);
      const [late, suspended] = await during(wrote("rent_buddy_profiles"), () => b.self(word), () => b.admin("suspend"));
      assert.equal(suspended.status, 200, got(suspended));
      assert.deepEqual(b.stored(), SUSPENDED);
      assert.deepEqual([late.status, late.body.error], [409, "invalid_state"], got(late));
      assert.ok(late.body.message);
    });
    it(`${word} works, and twice at once is one answer`, async () => {
      const b = buddy(status, state);
      const [late, first] = await during(wrote("rent_buddy_profiles"), () => b.self(word), () => b.self(word));
      assert.deepEqual([first.status, late.status, late.body.profile?.id], [200, 200, b.id], `${got(first)} ${got(late)}`);
    });
  }
  it("resume does not open a page that was put on hold in between, although it is still paused", async () => {
    const b = buddy("paused");
    const [late] = await during(wrote("rent_buddy_profiles"), () => b.self("resume"), async () => exec(`UPDATE rent_buddy_profiles SET admin_status='disabled',risk_hold=true WHERE id='${b.id}'`));
    assert.deepEqual(b.stored(), ["paused", "disabled"]);
    assert.deepEqual([late.status, late.body.error], [409, "invalid_state"], got(late));
  });
  it("approve and reject at once leave the first decision, and the news of an approval comes once", async () => {
    for (const [slow, quick, state] of [["approve", "reject", "rejected"], ["reject", "approve", "active"]] as const) {
      const b = buddy("pending", "pending_review"); b.trained();
      const [late, first] = await during(wrote("rent_buddy_profiles"), () => b.admin(slow), () => b.admin(quick, admin2));
      assert.equal(first.status, 200, got(first));
      assert.deepEqual(b.stored(), [state, state], slow);
      assert.deepEqual([late.status, late.body.error], [409, "invalid_state"], got(late));
      await b.told(1);
    }
    const c = buddy("pending", "pending_review"); c.trained();
    assert.equal((await c.admin("approve")).status, 200);
    await c.told(1);
    exec(`UPDATE notifications SET created_at=now()-interval '2 days' WHERE user_id='${c.user}'`); // past the time in which the same news is held back anyway
    assert.equal((await c.admin("approve")).status, 200);
    await c.told(1);
  });
  it("reactivate does not override a decision that came in between, and twice is one answer", async () => {
    for (const [quick, state] of [["reject", ["rejected", "rejected"]], ["suspend", ["suspended", "disabled"]]] as const) {
      const b = buddy("paused", "disabled");
      const [late, first] = await during(wrote("rent_buddy_profiles"), () => b.admin("reactivate"), () => b.admin(quick, admin2));
      assert.equal(first.status, 200, got(first));
      assert.deepEqual(b.stored(), state);
      assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
      assert.equal(scalar(`SELECT count(*) FROM rent_buddy_admin_actions WHERE target_id='${b.id}' AND action='reactivated'`), "0");
    }
    const c = buddy("suspended", "disabled"), both = await during(wrote("rent_buddy_profiles"), () => c.admin("reactivate"), () => c.admin("reactivate", admin2));
    for (const r of both) assert.deepEqual([r.status, r.body.ok], [200, true], got(r));
    assert.deepEqual(c.stored(), ["active", "active"]);
  });
  it("a profile on an administrator's hold is not sent for review again", async () => {
    const b = buddy("paused", "disabled"), r = await b.self("submit");
    assert.deepEqual(b.stored(), ["paused", "disabled"]);
    assert.deepEqual([r.status, r.body.error], [403, "admin_hold"], got(r));
  });
  it("of two opposite decisions of administrators about a Buddy the later one is told what the first was", async () => {
    const b = buddy("suspended", "disabled");
    const [late, first] = await during(wrote("rent_buddy_profiles"), () => b.admin("unsuspend"), () => b.admin("reject", admin2));
    assert.equal(first.status, 200, got(first));
    assert.deepEqual(b.stored(), ["rejected", "rejected"]);
    assert.deepEqual([late.status, late.body.error], [409, "invalid_state"], got(late));
    await b.told(1);
    assert.equal((await b.admin("reject")).status, 200, "the same decision again");
    await b.told(1);
  });
}

function application() {
  const user = person("lateapplicant"), id = randomUUID();
  exec(`INSERT INTO rent_buddy_applications(id,user_id,city,status,categories,languages) VALUES('${id}','${user}','Miami','pending',ARRAY['local_guide'],ARRAY['en']);
    INSERT INTO rent_buddy_training_checklist(application_id,user_id,item_key,completed) SELECT '${id}','${user}','item_'||n,true FROM generate_series(1,12) n`);
  return { user, id, decide: (status: string, who = admin) => call(who, "PATCH", `/rent-a-buddy/admin/applications/${id}`, { status }),
    stored: () => one<Row>(`SELECT status::text,(SELECT status::text FROM rent_buddy_profiles WHERE user_id='${user}') AS page FROM rent_buddy_applications WHERE id='${id}'`),
    told: (n: number) => counted(() => Number(scalar(`SELECT count(*) FROM notifications WHERE user_id='${user}'`)), n) };
}
const decides = /UPDATE public\."rent_buddy_applications"|"rab_decide_application"\([^]*"p_decision"/; // with 4485 one statement stores the whole decision
const trust = (user: string) => Number(scalar(`SELECT count(*) FROM trust_events WHERE user_id='${user}'`));
function administrators() {
  it("an application that was refused is not approved by an answer that comes later", async () => {
    const a = application();
    const [late, first] = await during(decides, () => a.decide("approved"), () => a.decide("rejected", admin2));
    assert.equal(first.status, 200, got(first));
    assert.deepEqual(a.stored(), { status: "rejected", page: null });
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    await a.told(1);
    assert.equal(trust(a.user), 0);
    assert.equal((await a.decide("approved")).status, 200, "who has seen the first decision may still change it");
    assert.deepEqual(a.stored(), { status: "approved", page: "active" });
  });
  it("two administrators who refuse an application at once tell the applicant once", async () => {
    const a = application();
    const [late, first] = await during(decides, () => a.decide("rejected"), () => a.decide("rejected", admin2));
    assert.deepEqual([first.status, late.status, a.stored().status], [200, 200, "rejected"], got(late));
    await a.told(1);
  });
  const flag = (severity = "critical") => {
    const about = person("lateflagged"), reporter = person("latereporter"), id = randomUUID();
    exec(`INSERT INTO rent_buddy_policy_flags(id,reporter_user_id,flagged_user_id,source_type,category,severity) VALUES('${id}','${reporter}','${about}','message','off_app_payment','${severity}');
      INSERT INTO rent_buddy_profiles(user_id,display_name,city,country,status,admin_status) VALUES('${about}','Synthetic Buddy','Miami','US','active','active')`);
    return { about, decide: (word: string, who = admin) => call(who, "POST", `/rent-a-buddy/admin/safety/flags/${id}/${word}`, { notes: word }),
      stored: async (status: string, penalties: number, hold: string) => { await counted(() => trust(about), penalties);
        assert.deepEqual([scalar(`SELECT status::text FROM rent_buddy_policy_flags WHERE id='${id}'`), scalar(`SELECT risk_hold FROM rent_buddy_profiles WHERE user_id='${about}'`)], [status, hold]); } };
  };
  it("a report that was dismissed brings no penalty, and one that was confirmed is not dismissed", async () => {
    const a = flag();
    const [late, first] = await during(wrote("rent_buddy_policy_flags"), () => a.decide("confirm"), () => a.decide("dismiss", admin2));
    assert.equal(first.status, 200, got(first));
    await a.stored("dismissed", 0, "f");
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    assert.equal((await a.decide("confirm")).status, 409, "nor afterwards");
    assert.equal((await a.decide("escalate")).status, 409);
    await a.stored("dismissed", 0, "f");
    const b = flag();
    const [dismiss, confirm] = await during(wrote("rent_buddy_policy_flags"), () => b.decide("dismiss"), () => b.decide("confirm", admin2));
    assert.equal(confirm.status, 200, got(confirm));
    await b.stored("resolved", 1, "t");
    assert.deepEqual([dismiss.status, dismiss.body.error], [409, "conflict"], got(dismiss));
  });
  it("a report confirmed twice at once brings one penalty, and an escalated one can still be decided", async () => {
    const a = flag();
    const [late, first] = await during(wrote("rent_buddy_policy_flags"), () => a.decide("confirm"), () => a.decide("confirm", admin2));
    assert.deepEqual([first.status, late.status, late.body.riskHold], [200, 200, "applied"], got(late));
    await a.stored("resolved", 1, "t");
    const b = flag("low");
    assert.equal((await b.decide("escalate")).status, 200);
    assert.equal((await b.decide("confirm")).status, 200);
    await b.stored("resolved", 1, "f");
    assert.equal((await b.decide("confirm")).status, 200);
    await b.stored("resolved", 1, "f");
  });
  it("a penalty that could not be recorded is recorded by the same confirmation again, once", async () => {
    const a = flag();
    const first = await refusing(/INSERT INTO public\."trust_events"/, 1, () => a.decide("confirm"));
    assert.deepEqual([first.status, first.body.error, first.body.riskHold, first.body.penalty], [503, "degraded_unavailable", "applied", "failed"], got(first));
    await a.stored("resolved", 0, "t");
    const again = await Promise.all([a.decide("confirm"), a.decide("confirm", admin2), a.decide("confirm")]);
    assert.deepEqual(again.map((r) => r.status), [200, 200, 200]);
    await a.stored("resolved", 1, "t");
    // One from before the penalties had a key of their own counts as well, however long ago it was.
    exec(`DELETE FROM trust_reviews WHERE source_event_id IN (SELECT id FROM trust_events WHERE user_id='${a.about}'); UPDATE trust_events SET id=gen_random_uuid(),created_at=now()-interval '40 days' WHERE user_id='${a.about}'`);
    assert.equal((await a.decide("confirm")).body.penalty, "recorded");
    await a.stored("resolved", 1, "t");
  });
  it("a consent to be tagged that was withdrawn is not given again by an older answer", async () => {
    const asks = person("lateasks"), target = person("latetarget"), b = buddy(), id = () => {
      const consent = randomUUID(), booking = randomUUID();
      exec(`SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status) VALUES('${booking}','${b.id}','${asks}',current_date,1,'Miami','svc','completed');
        INSERT INTO rent_buddy_tag_consents(id,booking_id,requester_id,target_id) VALUES('${consent}','${booking}','${asks}','${target}')`, { single: true });
      return consent;
    };
    const say = (who: string, c: string, word: string) => word === "delete" ? call(who, "DELETE", `/rent-a-buddy/tag-consents/${c}`) : call(who, "POST", `/rent-a-buddy/tag-consents/${c}/${word}`, {});
    const stored = (c: string) => scalar(`SELECT consent_status::text FROM rent_buddy_tag_consents WHERE id='${c}'`);
    const a = id();
    const [late, withdrawn] = await during(wrote("rent_buddy_tag_consents"), () => say(target, a, "approve"), () => say(asks, a, "delete"));
    assert.equal(withdrawn.status, 200, got(withdrawn));
    assert.equal(stored(a), "removed");
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    assert.equal((await say(target, a, "decline")).status, 409);
    assert.equal(stored(a), "removed");
    const c = id();
    const [approve, decline] = await during(wrote("rent_buddy_tag_consents"), () => say(target, c, "approve"), () => say(target, c, "decline"));
    assert.deepEqual([decline.status, stored(c), approve.status], [200, "declined", 409], got(approve));
    assert.equal((await say(target, c, "approve")).status, 200, "somebody may change their mind");
    assert.equal((await say(target, c, "approve")).status, 200, "and say it twice");
    assert.equal((await say(target, c, "decline")).status, 200);
  });
  it("whoever withdrew their request to tag may ask again, and nobody else's decision is undone by it", async () => {
    const b = buddy(), traveler = person("latetraveler"), booking = randomUUID();
    exec(`SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status) VALUES('${booking}','${b.id}','${traveler}',current_date,1,'Miami','svc','completed')`, { single: true });
    const ask = () => call(traveler, "POST", `/rent-a-buddy/bookings/${booking}/tag-consent`, { targetUserId: b.user });
    const say = (who: string, id: string, word: string) => word === "delete" ? call(who, "DELETE", `/rent-a-buddy/tag-consents/${id}`) : call(who, "POST", `/rent-a-buddy/tag-consents/${id}/${word}`, {});
    const first = await ask(), id = first.body.consent.id;
    const stored = () => scalar(`SELECT consent_status::text FROM rent_buddy_tag_consents WHERE id='${id}'`);
    assert.equal((await say(traveler, id, "delete")).status, 200);
    const [again, twice] = [await ask(), await ask()];
    assert.deepEqual([again.status, again.body.consent?.id, again.body.consent?.consent_status, twice.status, twice.body.status], [201, id, "pending", 200, "pending"], got(again));
    assert.equal((await say(b.user, id, "approve")).status, 200);
    for (const word of ["delete", "decline"]) { // the other person said no: asking again does not change that
      exec(`UPDATE rent_buddy_tag_consents SET consent_status='approved' WHERE id='${id}'`);
      assert.equal((await say(b.user, id, word)).status, 200);
      const is = stored(), asked = await ask();
      assert.deepEqual([asked.status, asked.body.status, stored()], [200, is, is], word);
    }
    // Neither does it when the person who asked takes a request back that was declined before.
    assert.equal((await say(traveler, id, "delete")).status, 200);
    assert.deepEqual([(await ask()).body.status, stored()], ["removed", "removed"]);
  });
  it("a featured post that two administrators take back at once is counted off once", async () => {
    const author = person("lateauthor"), post = randomUUID();
    exec(`INSERT INTO posts(id,author_id,content) VALUES('${post}','${author}','Synthetic'); INSERT INTO portava_featured(post_id,category,status) VALUES('${post}','best_photo','live');
      UPDATE profiles SET featured_count=5 WHERE id='${author}'`);
    const revoke = (who: string) => call(who, "POST", `/admin/featured/revoke/${post}`, { category: "best_photo" });
    const [late, first] = await during(wrote("portava_featured"), () => revoke(admin), () => revoke(admin2));
    assert.deepEqual([first.status, late.status, late.body.featured?.status], [200, 200, "declined"], got(late));
    assert.equal(scalar(`SELECT featured_count FROM profiles WHERE id='${author}'`), "4");
  });
  it("somebody who hides their review does not bring one back that an administrator removed", async () => {
    const author = person("latewriter"), id = randomUUID();
    exec(`INSERT INTO reviews(id,reviewer_id,entity_type,entity_id,rating) VALUES('${id}','${author}','place','${randomUUID()}',1)`);
    const remove = (who: string) => call(who, "DELETE", `/reviews/${id}`);
    const [late, first] = await during(wrote("reviews"), () => remove(author), () => remove(admin));
    assert.deepEqual([first.status, first.body.state], [200, "removed"], got(first));
    assert.equal(scalar(`SELECT state::text FROM reviews WHERE id='${id}'`), "removed");
    assert.deepEqual([late.status, late.body.state], [200, "removed"], got(late));
    assert.deepEqual([(await remove(author)).body.state, scalar(`SELECT state::text FROM reviews WHERE id='${id}'`)], ["removed", "removed"]);
  });
  for (const on of [false, true]) it(`somebody whose name was taken out of a memory does not come back by an older approval, ${on ? "with" : "without"} the memory kernel`, () => switched("memory_kernel_enabled", on, async () => {
    const by = on ? /public\."memory_kernel_execute"/ : wrote("memory_tags");
    const owner = person("lateowner"), tagged = person("latetagged"), id = randomUUID();
    exec(`INSERT INTO memories(id,owner_id,title,visibility,state) VALUES('${id}','${owner}','Rome','only_me','published'); INSERT INTO memory_tags(memory_id,tagged_user_id,status) VALUES('${id}','${tagged}','pending')`);
    const say = (who: string, action: string) => call(who, "PATCH", `/memories/${id}/tags/${tagged}`, { action });
    const stored = () => scalar(`SELECT status FROM memory_tags WHERE memory_id='${id}'`);
    const [late, removed] = await during(by, () => say(tagged, "approve"), () => say(owner, "remove"));
    assert.deepEqual([removed.status, stored()], [200, "removed"], got(removed));
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    assert.equal((await say(tagged, "approve")).status, 409, "nor afterwards");
    assert.equal(stored(), "removed");
    exec(`UPDATE memory_tags SET status='pending' WHERE memory_id='${id}'`);
    const [again, once] = await during(by, () => say(tagged, "approve"), () => say(tagged, "approve"));
    assert.deepEqual([once.status, again.status, stored()], [200, 200, "approved"], got(again));
  }));
}

// ── The two structures ───────────────────────────────────────────────────────

for (const withMigrations of [false, true]) {
  describe(`answers that come too late, ${withMigrations ? "with" : "without"} 4470 and 4471`, { skip }, () => {
    const copy = `late_answers_${withMigrations ? "with" : "without"}`;
    before(() => open(copy, withMigrations));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("meetups", meetups);
    describe("events", () => events(withMigrations));
    describe("trips", trips);
    describe("invite links", () => links(withMigrations));
    describe("proposals", () => proposals(withMigrations));
    describe("bookings", bookings);
    describe("autopilot", autopilot);
    describe("phone codes", phone);
    describe("Buddy pages", buddies);
    describe("administrators and small places", administrators);
  });
}

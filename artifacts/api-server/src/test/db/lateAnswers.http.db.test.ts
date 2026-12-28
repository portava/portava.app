/**
 * An answer that comes too late does not undo the one before it: meetups, join requests, trip proposals, invite links,
 * trips, Buddy profiles, reservations, Autopilot, phone codes and the small administrator places. Over HTTP through the
 * real routes and PostgreSQL, on two structures:
 *
 *   without 4470 and 4471   a copy of the database this suite is given, with both taken out where they are installed
 *   with both               every check, also those that only the database can hold
 *
 * The two answers meet in a fixed way: `during` lets a second request finish at the moment the first one is about to
 * send the named statement, after everything it has read. Nothing waits for a clock. Real: routes, supabase-js,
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
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATIONS = ["4470_meetup_confirm_and_invite_link", "4471_trip_proposal_expiry"].map((name) => file(`../../migrations/${name}.sql`));
const ROLLBACKS = ["4471-trip-proposal-expiry", "4470-meetup-confirm-and-invite-link"].map((name) => file(`../../../../../db/rollback/2026-12-28-${name}-rollback.sql`));
const installed = () => scalar("SELECT to_regprocedure('public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "", admin2 = "";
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
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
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
  exec(["rent_buddy_enabled", "trust_engine_enabled", "reservation_import_enabled", "COMPASS_ENABLED"].map((flag) =>
    `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://late-answers.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["meetups", "events", "trips-expansion", "tripDecisions", "tripReservations", "compassAutopilot", "phoneVerification", "rentABuddySpec", "adminFeatured", "reviews", "memories"]) {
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
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => JSON.stringify(a.body);
const wrote = (table: string) => new RegExp(`UPDATE public\\."${table}"`);

// ── Meetups ──────────────────────────────────────────────────────────────────

function meetup() {
  const m = randomUUID(), x = randomUUID(), y = randomUUID(), creator = person("latecreator"), guest = person("lateguest");
  exec(`INSERT INTO meetups(id,creator_id,title,status) VALUES('${m}','${creator}','Coffee','active');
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
}

// ── Join requests of an event ────────────────────────────────────────────────

function joinRequest(max: number | null = null) {
  const e = randomUUID(), host = person("latehost"), cohost = person("latecohost"), guest = person("lateguest");
  exec(`INSERT INTO events(id,host_id,title,state,visibility,starts_at,ends_at,max_attendees,waitlist_enabled) VALUES('${e}','${host}','Walk','open','public',now()+interval '3 days',now()+interval '3 days 2 hours',${max},${max !== null});
    INSERT INTO event_roles(event_id,user_id,role) VALUES('${e}','${cohost}','co_host');
    INSERT INTO event_join_requests(event_id,user_id) VALUES('${e}','${guest}')`);
  return { e, host, cohost, guest, answer: (who: string, action: string) => call(who, "PATCH", `/events/${e}/requests/${guest}`, { action }),
    stored: () => one<Row>(`SELECT (SELECT status FROM event_join_requests WHERE event_id='${e}' AND user_id='${guest}') AS request,
      (SELECT status::text FROM event_rsvps WHERE event_id='${e}' AND user_id='${guest}') AS seat`) };
}
function events() {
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
  it("a share link for one use is used once, and uses at once are both counted", async () => {
    const t = joinRequest(), viewer = person("lateviewer"), other = person("lateviewer");
    const link = (max: number | null) => { const token = randomUUID(); exec(`INSERT INTO event_share_links(event_id,creator_id,token,max_uses) VALUES('${t.e}','${t.host}','${token}',${max})`); return token; };
    const see = (who: string, token: string) => call(who, "GET", `/events/share-link/${token}/preview`);
    const used = (token: string) => Number(scalar(`SELECT use_count FROM event_share_links WHERE token='${token}'`));
    const single = link(1), many = link(null);
    const [late, first] = await during(wrote("event_share_links"), () => see(viewer, single), () => see(other, single));
    assert.deepEqual([first.status, late.status, used(single)], [200, 404, 1], got(late));
    const [a, b] = await during(wrote("event_share_links"), () => see(viewer, many), () => see(other, many));
    assert.deepEqual([a.status, b.status, used(many)], [200, 200, 2]);
  });
}

// ── Trips ────────────────────────────────────────────────────────────────────

function trip(status = "planning") {
  const t = randomUUID(), owner = person("lateowner");
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${t}','${owner}','Rome','Rome','${status}')`);
  return { t, owner, say: (word: string) => call(owner, "POST", `/trips/${t}/${word}`), status: () => scalar(`SELECT status FROM trips WHERE id='${t}'`) };
}
const kernel = (on: boolean) => exec(`UPDATE feature_flags SET enabled=${on} WHERE flag='trip_kernel_enabled'`);
const command = (who: string, t: string, type: string, payload: Row) => call(who, "POST", `/trips/${t}/commands`, { type, payload, idempotency_key: randomUUID() });

function trips() {
  it("a cancelled trip is not completed by an answer that comes later, nor a completed one cancelled into", async () => {
    const a = trip("active");
    const [late, first] = await during(wrote("trips"), () => a.say("complete"), () => a.say("cancel"));
    assert.equal(first.status, 200, got(first));
    assert.equal(a.status(), "cancelled");
    assert.deepEqual([late.status, late.body.error], [409, "invalid_state_transition"], got(late));
    const b = trip("active");
    const [cancel, archive] = await during(wrote("trips"), () => b.say("cancel"), () => b.say("archive"));
    assert.deepEqual([archive.status, b.status(), cancel.status], [200, "archived", 409], got(cancel));
    const c = trip("active");
    const [slow, quick] = await during(wrote("trips"), () => c.say("archive"), () => c.say("cancel"));
    assert.deepEqual([quick.status, c.status(), slow.status], [200, "cancelled", 409], got(slow));
  });
  it("the same answer twice at once is one answer: 200 for both and one entry in the trip's log", async () => {
    for (const [word, state] of [["cancel", "cancelled"], ["complete", "completed"], ["archive", "archived"]] as const) {
      const a = trip("active");
      const [late, first] = await during(wrote("trips"), () => a.say(word), () => a.say(word));
      assert.deepEqual([first.status, late.status, late.body.status, a.status()], [200, 200, state, state], got(late));
      assert.equal(late.body.idempotent, true, word);
      assert.equal(Number(scalar(`SELECT count(*) FROM trip_activity_log WHERE trip_id='${a.t}' AND event_type='trip_${state}'`)), 1, word);
    }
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
}
function autopilot() {
  const suggestion = () => {
    const a = trip(), item = randomUUID(), id = randomUUID();
    const at = (h: number) => `2027-03-01T${h}:00:00+00:00`;
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date,starts_at,ends_at,lock_type) VALUES('${item}','${a.t}','${a.owner}','Museum','activity','confirmed','manual','2027-03-01','${at(10)}','${at(11)}','flexible');
      INSERT INTO trip_autopilot_settings(trip_id,user_id,enabled,allow_move_flexible,allow_move_optional) VALUES('${a.t}','${a.owner}',true,true,true);
      INSERT INTO trip_autopilot_proposals(id,trip_id,user_id,issue_type,reason,changes,dedupe_key) VALUES('${id}','${a.t}','${a.owner}','manual','Later is better',
        '${JSON.stringify([{ itemId: item, title: "Museum", before: { startsAt: at(10), endsAt: at(11) }, after: { startsAt: at(14), endsAt: at(15) } }])}','late:${id}')`);
    return { ...a, answer: (word: string) => call(a.owner, "POST", `/autopilot/proposals/${id}/${word}`),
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
  return { user, id, self: (word: string) => call(user, "POST", `/rent-a-buddy/me/profile/${word}`, {}),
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
const trust = (user: string) => Number(scalar(`SELECT count(*) FROM trust_events WHERE user_id='${user}'`));
function administrators() {
  it("an application that was refused is not approved by an answer that comes later", async () => {
    const a = application();
    const [late, first] = await during(wrote("rent_buddy_applications"), () => a.decide("approved"), () => a.decide("rejected", admin2));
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
    const [late, first] = await during(wrote("rent_buddy_applications"), () => a.decide("rejected"), () => a.decide("rejected", admin2));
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
  it("somebody whose name was taken out of a memory does not come back by an older approval", async () => {
    const owner = person("lateowner"), tagged = person("latetagged"), id = randomUUID();
    exec(`INSERT INTO memories(id,owner_id,title,visibility,state) VALUES('${id}','${owner}','Rome','only_me','published'); INSERT INTO memory_tags(memory_id,tagged_user_id,status) VALUES('${id}','${tagged}','pending')`);
    const say = (who: string, action: string) => call(who, "PATCH", `/memories/${id}/tags/${tagged}`, { action });
    const stored = () => scalar(`SELECT status FROM memory_tags WHERE memory_id='${id}'`);
    const [late, removed] = await during(wrote("memory_tags"), () => say(tagged, "approve"), () => say(owner, "remove"));
    assert.deepEqual([removed.status, stored()], [200, "removed"], got(removed));
    assert.deepEqual([late.status, late.body.error], [409, "conflict"], got(late));
    assert.equal((await say(tagged, "approve")).status, 409, "nor afterwards");
    assert.equal(stored(), "removed");
    exec(`UPDATE memory_tags SET status='pending' WHERE memory_id='${id}'`);
    const [again, once] = await during(wrote("memory_tags"), () => say(tagged, "approve"), () => say(tagged, "approve"));
    assert.deepEqual([once.status, again.status, stored()], [200, 200, "approved"], got(again));
  });
}

// ── The two structures ───────────────────────────────────────────────────────

for (const withMigrations of [false, true]) {
  describe(`answers that come too late, ${withMigrations ? "with" : "without"} 4470 and 4471`, { skip }, () => {
    const copy = `late_answers_${withMigrations ? "with" : "without"}`;
    before(() => open(copy, withMigrations));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("meetups", meetups);
    describe("events", events);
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

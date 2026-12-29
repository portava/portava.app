/**
 * Places on a trip, requests to join, the state of a trip and appeals about it: what is decided stays decided, the same
 * tap again is one answer, and somebody who is told that it worked can rely on it. Over HTTP through the real routes and
 * PostgreSQL, on two structures:
 *
 *   without 4473   what the server does by itself
 *   with 4473      also what only the database can hold under the lock of the trip
 *
 * Every case that has two ways runs with the trip kernel off and on. `during` lets a second request finish at the moment
 * the first one is about to send the named statement, after everything it has read; nothing waits for a clock. Real:
 * routes, supabase-js, triggers, functions. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped.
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
import { invalidateFlagsCache } from "../../compass/flags.js";
import { adminRestoreTripParticipant } from "../../domain/trips/commands/adminRestoreTripParticipant.js";
import { invitationRevision } from "../../domain/trips/commands/tripInviteResponse.js";
import { TRAIL_PAYMENT_HEADER } from "../../domain/trips/policies/trailPaymentNotice.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = file("../../migrations/4473_trip_places_under_the_lock.sql");
const ROLLBACK = file("../../../../../db/rollback/2026-12-28-4473-trip-places-under-the-lock-rollback.sql");
const installed = () => scalar("SELECT position('-- 4473 ' IN pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure)) > 0") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row; trail?: string | null };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0;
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
/** What a route still does after its answer (notices, pushes) is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION : ROLLBACK);
  exec("INSERT INTO feature_flags(flag,enabled) VALUES('push_notifications_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true");
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://trip-places.invalid", tokens: () => signedIn });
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
  for (const name of ["trips-expansion", "trips", "requests", "appeals", "admin"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  admin = person("placeadmin");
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
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01',expo_push_token='ExponentPushToken[${id}]' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": randomUUID(), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row, trail: res.headers.get(TRAIL_PAYMENT_HEADER) };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));

/** Runs `what` with the trip kernel on or off, and leaves the switch as the database had it. */
async function withKernel(on: boolean, what: () => Promise<void>): Promise<void> {
  const was = scalar("SELECT enabled FROM feature_flags WHERE flag='trip_kernel_enabled'"), set = (v: unknown) => { exec(`UPDATE feature_flags SET enabled=${v} WHERE flag='trip_kernel_enabled'`); invalidateFlagsCache(); };
  assert.ok(was, "trip_kernel_enabled is not in the database");
  try { set(on); await what(); await settled(); } finally { set(was.startsWith("t")); }
}
const both = (name: string, what: (on: boolean) => Promise<void>) => { for (const on of [false, true]) it(`${name}, ${on ? "with" : "without"} the kernel`, () => withKernel(on, () => what(on))); };

const KERNEL = /public\."trip_kernel_execute"/;
/** The organizer makes a member of somebody invited, without the kernel: 4473's function, or the row itself. */
const ROLE = /public\."trip_legacy_role_change"|UPDATE public\."trip_members"/;
const writes = (table: string) => new RegExp(`(UPDATE|INSERT INTO|DELETE FROM) public\\."${table}"`);

function trip(status = "active", more: Row = {}) {
  const t = randomUUID(), owner = person("placeowner"), row: Row = { title: "Rome", destination_city: "Rome", status, allow_join_requests: true, ...more };
  exec(`INSERT INTO trips(id,owner_id,${Object.keys(row).join(",")}) VALUES('${t}','${owner}',${Object.values(row).map((v) => typeof v === "string" ? `'${v}'` : String(v)).join(",")})`);
  exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${owner}','owner','accepted') ON CONFLICT DO NOTHING`);
  return {
    t, owner, say: (word: string, headers?: Record<string, string>) => call(owner, "POST", `/trips/${t}/${word}`, undefined, headers),
    is: () => one<Row>(`SELECT status::text AS status,title,visibility::text AS visibility FROM trips WHERE id='${t}'`),
    place: (who: string) => one<Row>(`SELECT (SELECT role::text||'/'||status FROM trip_members WHERE trip_id='${t}' AND user_id='${who}') AS at`).at as string | null,
    ask: (who: string) => call(who, "POST", `/trips/${t}/join-request`, { message: "please" }),
    asked: (who: string) => rows<Row>(`SELECT id,status FROM trip_join_requests WHERE trip_id='${t}' AND user_id='${who}'`),
    answer: (who: string, request: string, word: string) => call(who, "POST", `/trips/${t}/join-requests/${request}/${word}`),
    queue: async (who = owner) => { const r = await call(who, "GET", "/trips/join-requests"); assert.equal(r.status, 200, got(r)); return (r.body.requests as Row[]).filter((x) => x.tripId === t).map((x) => x.id as string); },
    invite: (who: string) => call(owner, "POST", `/trips/${t}/invite`, { userId: who }),
    remove: (who: string) => call(owner, "DELETE", `/trips/${t}/members/${who}`),
    leave: async (who: string) => call(who, "POST", `/trips/${t}/leave`),
    join: (who: string, role = "member") => exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${who}','${role}','accepted')`),
    link: () => {
      const id = randomUUID(), token = randomUUID();
      exec(`INSERT INTO trip_invite_links(id,trip_id,token,created_by,expires_at) VALUES('${id}','${t}','${token}','${owner}',now()+interval '1 day')`);
      return { id, preview: (who: string) => call(who, "GET", `/trips/invite-link/${token}/preview`), accept: (who: string) => call(who, "POST", `/trips/invite-link/${token}/accept`),
        used: () => one<Row>(`SELECT use_count AS uses,(SELECT count(*)::int FROM trip_invite_link_attempts WHERE link_id='${id}') AS claims FROM trip_invite_links WHERE id='${id}'`) };
    },
    logged: (type: string) => count(`trip_activity_log WHERE trip_id='${t}' AND event_type='${type}'`),
  };
}
/** Somebody shares where they are with the crew of the trip. Returns what became of it. */
function share(t: string, who: string) {
  const id = randomUUID();
  exec(`INSERT INTO trip_crew_location_sessions(id,user_id,trip_id,expires_at,status) VALUES('${id}','${who}','${t}',now()+interval '1 hour','active')`);
  return () => scalar(`SELECT status FROM trip_crew_location_sessions WHERE id='${id}'`);
}
const block = (a: string, b: string) => exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${a}','${b}')`);

// ── A request to join ────────────────────────────────────────────────────────

function requests(withMigration: boolean) {
  both("a request is not approved after the organizer or the traveler blocked the other, and is not offered either", async (on) => {
    for (const who of ["organizer", "traveler"]) {
      const a = trip(), guest = person("placeguest"), cohost = person("placecohost");
      a.join(cohost, "co_host");
      const request = (await a.ask(guest)).body.requestId as string;
      assert.deepEqual(await a.queue(), [request]);
      assert.deepEqual(await a.queue(cohost), [request]);
      who === "organizer" ? block(a.owner, guest) : block(guest, a.owner);
      assert.deepEqual([await a.queue(), await a.queue(cohost)], [[], []], `${who}: in the list`);
      for (const approver of [a.owner, cohost]) {
        const r = await a.answer(approver, request, "approve");
        assert.deepEqual([r.status, r.body.error], [404, "not_found"], got(r));
        assert.doesNotMatch(JSON.stringify(r.body), /block/i, "a block is not told");
      }
      assert.equal(a.place(guest), null);
      assert.deepEqual(a.asked(guest), [{ id: request, status: "pending" }]);
    }
    if (!withMigration) return;
    const b = trip(), late = person("placeguest"), request = (await b.ask(late)).body.requestId as string;
    const [r] = await during(on ? KERNEL : writes("trip_members"), () => b.answer(b.owner, request, "approve"), async () => block(late, b.owner));
    assert.equal(b.place(late), null, got(r));
    assert.ok(r.status >= 400 && r.status < 500, got(r));
    assert.doesNotMatch(JSON.stringify(r.body), /block/i);
  });
  both("a block with the co-host alone does not stop the co-host from answering", async () => {
    const a = trip(), guest = person("placeguest"), cohost = person("placecohost");
    a.join(cohost, "co_host");
    const request = (await a.ask(guest)).body.requestId as string;
    block(guest, cohost);
    assert.deepEqual(await a.queue(cohost), [request]);
    const r = await a.answer(cohost, request, "approve");
    assert.deepEqual([r.status, a.place(guest)], [200, "member/accepted"], got(r));
  });
  both("somebody who was approved once and removed later can ask again, is approved again and hears of it again", async () => {
    const a = trip(), guest = person("placeguest");
    const first = (await a.ask(guest)).body.requestId as string;
    assert.equal((await a.answer(a.owner, first, "approve")).status, 200);
    assert.equal((await a.ask(guest)).body.status, "already_member", "on the trip there is nothing to ask");
    assert.equal((await a.remove(guest)).status, 200);
    const again = await a.ask(guest);
    assert.deepEqual([again.status, again.body.status], [201, "pending"], got(again));
    assert.deepEqual(a.asked(guest), [{ id: again.body.requestId, status: "pending" }]);
    assert.deepEqual(await a.queue(), [again.body.requestId]);
    const same = await a.ask(guest);
    assert.deepEqual([same.status, same.body.status, same.body.requestId], [200, "already_requested", again.body.requestId], got(same));
    assert.equal((await a.answer(a.owner, again.body.requestId, "approve")).status, 200);
    assert.equal(a.place(guest), "member/accepted");
  });
  both("two repeated requests of somebody who was removed are one request", async () => {
    for (const at of [/DELETE FROM public\."trip_join_requests"/, /INSERT INTO public\."trip_join_requests"/]) {
      const a = trip(), guest = person("placeguest"), first = (await a.ask(guest)).body.requestId as string;
      await a.answer(a.owner, first, "approve");
      await a.remove(guest);
      const [late, early] = await during(at, () => a.ask(guest), () => a.ask(guest));
      assert.deepEqual([early.status, early.body.status], [201, "pending"], got(early));
      assert.deepEqual([late.status, late.body.status, late.body.requestId], [200, "already_requested", early.body.requestId], got(late));
      assert.equal(a.asked(guest).length, 1);
    }
  });
  both("a request that is being answered with a seat is not asked again behind the approval", async () => {
    const a = trip(), guest = person("placeguest"), request = (await a.ask(guest)).body.requestId as string;
    // The traveler taps once more. No seat was there when this tap looked, and the approval is stored before it reads the request.
    const [late] = await during(/FROM public\."trip_join_requests"/, () => a.ask(guest), () => a.answer(a.owner, request, "approve"));
    assert.deepEqual([late.status, late.body.status], [200, "already_member"], got(late));
    assert.deepEqual([a.asked(guest).map((x) => x.status), a.place(guest)], [["approved"], "member/accepted"]);
  });
  both("a declined request is not opened again by asking, and the person is told that", async () => {
    const a = trip(), guest = person("placeguest"), request = (await a.ask(guest)).body.requestId as string;
    assert.equal((await a.answer(a.owner, request, "decline")).status, 200);
    for (let times = 0; times < 2; times += 1) {
      const again = await a.ask(guest);
      assert.deepEqual([again.status, again.body.error], [409, "conflict"], got(again));
      assert.match(again.body.message, /declined/);
    }
    assert.deepEqual(a.asked(guest), [{ id: request, status: "declined" }]);
  });
  both("a request to a Rent-a-Buddy host stays as it was decided, and the person is told what they can do", async () => {
    const a = trip(), guest = person("placeguest"), request = randomUUID(), host = randomUUID();
    exec(`INSERT INTO rent_buddy_profiles(id,user_id,city) VALUES('${host}','${a.owner}','Rome')`);
    exec(`INSERT INTO trip_join_requests(id,trip_id,user_id,status,rent_buddy_host_id) VALUES('${request}','${a.t}','${guest}','approved','${host}')`);
    const again = await a.ask(guest);
    assert.deepEqual([again.status, again.body.message], [409, "Ask the organizer to invite you again."], got(again));
    assert.deepEqual(a.asked(guest), [{ id: request, status: "approved" }]);
  });
  both("the same request twice at once is one request, and both hear its number", async () => {
    const a = trip(), guest = person("placeguest");
    const [late, first] = await during(/INSERT INTO public\."trip_join_requests"/, () => a.ask(guest), () => a.ask(guest));
    assert.deepEqual([first.status, first.body.status], [201, "pending"], got(first));
    assert.deepEqual([late.status, late.body.status, late.body.requestId], [200, "already_requested", first.body.requestId], got(late));
    assert.equal((await a.answer(guest, first.body.requestId, "cancel")).status, 200);
    const [slow, quick] = await during(/UPDATE public\."trip_join_requests"/, () => a.ask(guest), () => a.ask(guest));
    assert.deepEqual([quick.status, slow.status, slow.body.status, slow.body.requestId], [201, 200, "already_requested", quick.body.requestId], got(slow));
    await settled();
    assert.equal(a.logged("join_request_created"), 2);
  });
}

// ── Invited, and coming by another door ──────────────────────────────────────

function invited() {
  both("an invited person joins by a link, and does not have to ask", async () => {
    const a = trip(), guest = person("placeguest"), link = a.link();
    assert.equal((await a.invite(guest)).status, 201);
    const asked = await a.ask(guest);
    assert.deepEqual([asked.status, asked.body.error], [409, "invitation_pending"], got(asked));
    assert.match(asked.body.message, /invitation/);
    assert.deepEqual(a.asked(guest), []);
    const seen = await link.preview(guest);
    assert.deepEqual([seen.status, seen.body.alreadyMember], [200, false], got(seen));
    const joined = await link.accept(guest);
    assert.deepEqual([joined.status, joined.body.status, joined.body.tripId], [201, "joined", a.t], got(joined));
    assert.equal(a.place(guest), "member/accepted");
    assert.deepEqual(link.used(), { uses: 0, claims: 0 }, "the invitation let them in, and the link lost no place");
    const again = await link.accept(guest);
    assert.deepEqual([again.status, again.body.status], [200, "already_member"], got(again));
    assert.equal((await link.preview(guest)).body.alreadyMember, true);
  });
  both("joining by a link answers the invitation as accepting it does: the organizer hears of it once, the own request closes, the chat is open", async () => {
    const a = trip(), guest = person("placeguest"), link = a.link();
    const request = (await a.ask(guest)).body.requestId as string;
    await a.invite(guest);
    await settled();
    pushed.length = 0;
    assert.equal((await link.accept(guest)).status, 201);
    await settled();
    const told = () => [count(`notifications WHERE user_id='${a.owner}' AND event_type='trip.invite_accepted'`), pushed.filter((p) => p.includes(a.owner)).length];
    assert.deepEqual(told(), [1, 1]);
    assert.deepEqual(a.asked(guest), [{ id: request, status: "cancelled" }]);
    assert.equal(count(`message_thread_members m JOIN message_threads h ON h.id=m.thread_id WHERE h.trip_id='${a.t}' AND h.thread_type='trip' AND m.user_id='${guest}' AND m.left_at IS NULL`), 1);
    assert.equal((await link.accept(guest)).status, 200);
    await settled();
    assert.deepEqual(told(), [1, 1]);
  });
  both("an invited person who opens a link to a full trip is told that it is full", async () => {
    const a = trip("active", { max_members: 3 }), guest = person("placeguest"), link = a.link();
    a.join(person("placeguest"));
    assert.equal((await a.invite(guest)).status, 201);
    exec(`UPDATE trips SET max_members=2 WHERE id='${a.t}'`);
    const r = await link.accept(guest);
    assert.deepEqual([r.status, r.body.error, r.body.reason, a.place(guest)], [410, "gone", "trip_full", "invited/accepted"], got(r));
  });
  both("the link twice at once lets an invited person in once", async (on) => {
    const a = trip(), guest = person("placeguest"), link = a.link();
    await a.invite(guest);
    const [late, first] = await during(on ? KERNEL : /trip_(legacy_invitation_response|invitation_response_once)/, () => link.accept(guest), () => link.accept(guest));
    assert.deepEqual([first.status, first.body.status, late.status, late.body.status], [201, "joined", 200, "already_member"], `${got(first)} ${got(late)}`);
    assert.equal(a.place(guest), "member/accepted");
  });
  both("somebody who left and was invited again decides that in the invitation, not by a link", async () => {
    const a = trip(), guest = person("placeguest"), link = a.link();
    a.join(guest);
    assert.equal((await a.leave(guest)).status, 200);
    const back = await a.invite(guest);
    assert.equal(back.status, 201, got(back));
    const joined = await link.accept(guest);
    assert.deepEqual([joined.status, joined.body.error], [409, "invitation_pending"], got(joined));
    assert.equal(a.place(guest), "invited/invited");
  });
  both("a link says that the invitation is gone when it was withdrawn or declined at that moment, and then lets the person in as anybody", async (on) => {
    const at = on ? KERNEL : /trip_(legacy_invitation_response|invitation_response_once)/;
    for (const word of ["withdrawn", "declined"]) {
      const a = trip(), guest = person("placeguest"), link = a.link();
      await a.invite(guest);
      const [late, gone] = await during(at, () => link.accept(guest),
        () => word === "declined" ? call(guest, "POST", `/trips/${a.t}/decline-invite`) : call(a.owner, "POST", `/me/requests/trip_invite/${a.t}/cancel`, { inviteeId: guest }));
      assert.equal(gone.status, 200, got(gone));
      assert.deepEqual([late.status, late.body.error, late.body.message, a.place(guest)], [409, "invitation_closed", "This invitation is not open any more. Open the link again.", null], `${word}: ${got(late)}`);
      const again = await link.accept(guest);
      assert.deepEqual([again.status, again.body.status, a.place(guest)], [201, "joined", "member/accepted"], `${word}: ${got(again)}`);
    }
    // Gone a moment earlier: after the first look at the place, before the look at the invitation.
    for (const back of [false, true]) {
      const c = trip(), guest = person("placeguest"), link = c.link();
      if (back) { c.join(guest); assert.equal((await c.leave(guest)).status, 200); }
      assert.equal((await c.invite(guest)).status, 201);
      const seen = invitationRevision(c.t, guest, c.owner, one<Row>(`SELECT to_jsonb(m) AS row FROM trip_members m WHERE trip_id='${c.t}' AND user_id='${guest}'`).row);
      const [late, gone] = await during(/created_at.*FROM public\."trip_members"/s, () => link.accept(guest), () => call(guest, "POST", `/trips/${c.t}/decline-invite`, undefined, { "x-trip-invitation-revision": seen }));
      assert.equal(gone.status, 200, got(gone));
      assert.deepEqual([late.status, late.body.error, c.place(guest)], [409, "invitation_closed", back ? "member/left" : null], got(late));
    }
    const b = trip(), other = person("placeguest"), way = b.link();
    await b.invite(other);
    const [ended] = await during(at, () => way.accept(other),
      async () => { await call(b.owner, "POST", `/me/requests/trip_invite/${b.t}/cancel`, { inviteeId: other }); await b.say("cancel"); });
    assert.deepEqual([ended.status, ended.body.error, b.place(other)], [410, "gone", null], got(ended));
  });
  both("an invitation is not accepted by a link across a block, nor on a trip that ended", async (on) => {
    const a = trip(), guest = person("placeguest"), link = a.link();
    await a.invite(guest);
    const [late] = await during(on ? KERNEL : /trip_(legacy_invitation_response|invitation_response_once)/, () => link.accept(guest), () => a.say("cancel"));
    assert.ok(late.status >= 400 && late.status < 500, got(late));
    assert.notEqual(a.place(guest), "member/accepted");
    const b = trip(), other = person("placeguest"), way = b.link();
    await b.invite(other);
    block(b.owner, other);
    const r = await way.accept(other);
    assert.equal(r.status, 404, got(r));
    assert.notEqual(b.place(other), "member/accepted");
  });
}

// ── A place on a trip that ends, and somebody who left ───────────────────────

function places(withMigration: boolean) {
  for (const on of [false, true]) {
    const way = on ? "with the kernel" : "without the kernel", at = on ? KERNEL : writes("trip_members");
    if (withMigration) it(`nobody gets a place or an invitation on a trip that ends at that moment, ${way}`, () => withKernel(on, async () => {
      for (const word of ["cancel", "complete", "archive"]) {
        const a = trip(), guest = person("placeguest"), request = (await a.ask(guest)).body.requestId as string;
        const [approved, ended] = await during(at, () => a.answer(a.owner, request, "approve"), () => a.say(word));
        assert.equal(ended.status, 200, got(ended));
        assert.deepEqual([approved.status, approved.body.error, a.place(guest)], [410, "gone", null], `${word}: ${got(approved)}`);
        assert.equal(a.asked(guest)[0]!.status, "pending");
        assert.equal(count(`trip_join_requests WHERE id='${request}' AND reviewed_at IS NULL AND reviewed_by IS NULL`), 1, `${word}: nobody holds the request any more`);
      }
      const b = trip(), joiner = person("placeguest"), link = b.link();
      const [joined] = await during(at, () => link.accept(joiner), () => b.say("cancel"));
      assert.deepEqual([joined.status, joined.body.error, joined.body.reason, b.place(joiner)], [410, "gone", "trip_inactive", null], got(joined));
      assert.deepEqual(link.used(), { uses: 0, claims: 0 });
      const c = trip(), friend = person("placeguest");
      const [sent] = await during(at, () => c.invite(friend), () => c.say("cancel"));
      assert.deepEqual([sent.status, sent.body.error, c.place(friend)], [410, "gone", null], got(sent));
      await settled();
      assert.equal(pushed.filter((p) => p.includes(friend) && p.includes("trip_invite_received")).length, 0, "nobody is told of an invitation that is not there");
      const d = trip(), added = person("placeguest");
      const [seat] = await during(at, () => call(d.owner, "POST", `/trips/${d.t}/members`, { userId: added }), () => d.say("cancel"));
      assert.deepEqual([seat.status, seat.body.error, d.place(added)], [410, "gone", null], got(seat));
      const e = trip(), waiting = person("placeguest"), wish = (await e.ask(waiting)).body.requestId as string;
      await e.invite(waiting);
      const [taken] = await during(on ? KERNEL : ROLE, () => e.answer(e.owner, wish, "approve"), () => e.say("cancel"));
      assert.deepEqual([taken.status, e.place(waiting)], [410, "invited/accepted"], got(taken));
      for (const [word, answer] of [["cancel", [410, "gone"]], ["complete", [410, "gone"]], ["archive", [410, "gone"]], ["block", null]] as const) {
        const f = trip(), open = person("placeguest");
        await f.invite(open);
        const [made] = await during(on ? KERNEL : ROLE, () => call(f.owner, "POST", `/trips/${f.t}/members`, { userId: open }), async () => { if (word === "block") block(open, f.owner); else await f.say(word); });
        if (answer) assert.deepEqual([made.status, made.body.error], answer, `${word}: ${got(made)}`);
        assert.ok(made.status >= 400 && made.status < 500, `${word}: ${got(made)}`);
        assert.doesNotMatch(JSON.stringify(made.body), /block/i);
        assert.equal(f.place(open), "invited/accepted", word);
      }
    }));
    if (withMigration) it(`a row that the server does not write is not asked, ${way}`, () => withKernel(on, async () => {
      const a = trip("completed"), kept = person("placeguest");
      a.join(kept);
      assert.equal(a.place(kept), "member/accepted");
    }));
    it(`accepting an invitation while the organizer adds the same person goes through on both sides, ${way}`, () => withKernel(on, async () => {
      const a = trip(), guest = person("placeguest");
      await a.invite(guest);
      const seat = one<Row>(`SELECT to_jsonb(m) AS row FROM trip_members m WHERE trip_id='${a.t}' AND user_id='${guest}'`).row as Row;
      const accepting = await pool.connect();
      let adding: Promise<Answer>;
      try {
        await accepting.query(`BEGIN; SELECT 1 FROM trips WHERE id='${a.t}' FOR UPDATE`); // as every acceptance begins
        let answered = false;
        adding = call(a.owner, "POST", `/trips/${a.t}/members`, { userId: guest }).finally(() => { answered = true; });
        while (!answered && !(await accepting.query("SELECT pg_stat_clear_snapshot()"), await accepting.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rowCount) await new Promise((ok) => setTimeout(ok, 2));
        const organizerFirst = answered, review = lit(JSON.stringify({ host: a.owner, status: seat.status, created_at: seat.created_at }));
        const accepted = await accepting.query(`SELECT trip_legacy_invitation_response('${a.t}','${guest}','${guest}','accept',${review}) AS r`);
        await accepting.query("COMMIT");
        assert.equal(accepted.rows[0].r.ok, !organizerFirst, "it is accepted, unless the organizer was first");
      } catch (e) { await accepting.query("ROLLBACK"); throw e; } finally { accepting.release(); }
      const added = await adding;
      assert.deepEqual([added.status, a.place(guest)], [200, "member/accepted"], got(added));
    }));
    it(`adding somebody whose place changed at that moment changes nothing, ${way}`, () => withKernel(on, async () => {
      const a = trip(), guest = person("placeguest");
      await a.invite(guest);
      const [added] = await during(on ? KERNEL : ROLE, () => call(a.owner, "POST", `/trips/${a.t}/members`, { userId: guest }), () => call(guest, "POST", `/trips/${a.t}/decline-invite`));
      assert.ok(added.status >= 400 && added.status < 500, got(added));
      assert.equal(a.place(guest), null);
    }));
    if (withMigration || !on) it(`somebody who has just left is not removed on top of it, and comes back only by an invitation, ${way}`, () => withKernel(on, async () => {
      const a = trip(), guest = person("placeguest"), link = a.link();
      a.join(guest);
      const [removed, left] = await during(at, () => a.remove(guest), () => a.leave(guest));
      assert.equal(left.status, 200, got(left));
      assert.deepEqual([removed.status, removed.body.error, a.place(guest)], [409, "membership_changed", "member/left"], got(removed));
      assert.equal((await a.ask(guest)).status, 409);
      assert.equal((await link.accept(guest)).status, 409);
      assert.equal(a.place(guest), "member/left");
    }));
    it(`ordinary places are given as before, ${way}`, () => withKernel(on, async () => {
      const a = trip("planning"), [x, y, z] = [person("placeguest"), person("placeguest"), person("placeguest")];
      assert.equal((await a.answer(a.owner, (await a.ask(x)).body.requestId, "approve")).status, 200);
      assert.equal((await a.link().accept(y)).status, 201);
      assert.equal((await a.invite(z)).status, 201);
      assert.deepEqual([a.place(x), a.place(y), a.place(z)], ["member/accepted", "member/accepted", "invited/accepted"]);
      const cancelled = await call(a.owner, "POST", `/me/requests/trip_invite/${a.t}/cancel`, { inviteeId: z });
      assert.deepEqual([cancelled.status, a.place(z)], [200, null], got(cancelled));
      assert.equal((await a.remove(x)).status, 200);
      assert.equal(a.place(x), null);
    }));
  }
}

// ── The state of a trip ──────────────────────────────────────────────────────
const NOW = Date.now(), day = (n: number) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10); // days from today
function states() {
  for (const [name, path] of [["", ""], [" of the settings", "/settings"]]) {
    both(`a small edit${name} that arrives late neither opens an ended trip again nor is lost`, async (on) => {
      for (const [word, state] of [["complete", "completed"], ["cancel", "cancelled"], ["archive", "archived"]] as const) for (const dated of [false, true]) {
        const a = trip("active", dated ? { start_date: day(-30), end_date: day(330) } : {});
        const edit = () => call(a.owner, "PATCH", `/trips/${a.t}${path}`, { title: "Rome again" });
        const [late, ended] = await during(on ? KERNEL : writes("trips"), edit, () => a.say(word));
        assert.equal(ended.status, 200, got(ended));
        assert.deepEqual([late.status, a.is().status, a.is().title], [200, state, "Rome again"], `${word}: ${got(late)}`);
        assert.equal(late.body.status, state, "the answer says what is true now");
        const known = await call(a.owner, "PATCH", `/trips/${a.t}${path}`, { title: "Rome once more" });
        assert.deepEqual([known.status, known.body.status, a.is().status, a.is().title], [200, state, state, "Rome once more"], `${word}, and whoever has seen it only corrects the title: ${got(known)}`);
      }
    });
    both(`an edit${name} of the dates is judged on the trip as it is then`, async (on) => {
      const dates = { startDate: "2099-05-01", endDate: "2099-05-09" }, at = on ? KERNEL : writes("trips");
      const a = trip("active");
      const [late] = await during(at, () => call(a.owner, "PATCH", `/trips/${a.t}${path}`, dates), () => a.say("cancel"));
      assert.deepEqual([late.status, late.body.status, a.is().status], [200, "cancelled", "cancelled"], got(late));
      for (const edit of [dates, { startDate: "2020-05-01", endDate: "2099-05-09" }]) {
        const e = trip("active"), member = person("placeguest");
        e.join(member);
        const [behind, done] = await during(at, () => call(e.owner, "PATCH", `/trips/${e.t}${path}`, edit), () => e.say("complete"));
        assert.equal(done.status, 200, got(done));
        assert.deepEqual([behind.status, behind.body.status, e.is().status], [200, "completed", "completed"], got(behind));
        assert.equal(scalar(`SELECT start_date||'/'||end_date FROM trips WHERE id='${e.t}'`), `${edit.startDate}/${edit.endDate}`, "the dates are saved");
        const reopened = await call(e.owner, "PATCH", `/trips/${e.t}${path}`, { endDate: "2099-05-10" });
        assert.notEqual(reopened.body.status, "completed", `whoever has seen that it is completed opens it again with new dates: ${got(reopened)}`);
      }
      for (const word of ["cancel", "complete"]) {
        const d = trip("planning", { start_date: "2020-05-01", end_date: "2099-05-09" });
        const [asked] = await during(at, () => call(d.owner, "PATCH", `/trips/${d.t}${path}`, { status: "active" }), () => d.say(word));
        assert.deepEqual([asked.status, d.is().status], [409, word === "cancel" ? "cancelled" : "completed"], got(asked));
      }
      const b = trip("planning");
      const plain = await call(b.owner, "PATCH", `/trips/${b.t}${path}`, dates);
      assert.deepEqual([plain.status, plain.body.status, b.is().status], [200, "upcoming", "upcoming"], got(plain));
      const c = trip("planning"), title = () => call(c.owner, "PATCH", `/trips/${c.t}${path}`, { title: "Other" });
      const [moved] = await during(at, () => call(c.owner, "PATCH", `/trips/${c.t}${path}`, dates), title);
      assert.deepEqual([moved.status, c.is()], [200, { status: "upcoming", title: "Other", visibility: c.is().visibility }], got(moved));
    });
  }
  for (const [name, path] of [["", ""], [" of the settings", "/settings"]]) {
    both(`a small edit${name} that was read before a completed trip was opened again leaves the live shares alone`, async (on) => {
      const a = trip("completed", { start_date: "2020-05-01", end_date: "2099-05-09" }), member = person("placeguest"), save = (body: Row) => call(a.owner, "PATCH", `/trips/${a.t}${path}`, body);
      a.join(member);
      const [late, became] = await during(on ? KERNEL : writes("trips"), () => save({ title: "Rome again" }), async () => { assert.equal((await save({ endDate: "2099-05-10" })).body.status, "active"); return share(a.t, member); });
      assert.deepEqual([late.status, late.body.status, a.is().status, a.is().title, became()], [200, "active", "active", "Rome again", "active"], got(late));
      const ended = await save({ startDate: "2020-05-01", endDate: "2020-05-02" });
      assert.deepEqual([ended.status, ended.body.status, became()], [200, "completed", "stopped"], "an edit that ends the trip still ends them");
    });
    it(`an edit${name} that ended the trip and arrives once more leaves a trip alone that was opened again`, () => withKernel(true, async () => {
      const a = trip("active", { start_date: "2020-05-01", end_date: "2099-05-09" }), member = person("placeguest"), key = { "idempotency-key": randomUUID() };
      a.join(member);
      const save = (body: Row, headers?: Record<string, string>) => call(a.owner, "PATCH", `/trips/${a.t}${path}`, body, headers), end = () => save({ endDate: "2020-05-02" }, key);
      assert.equal((await end()).body.status, "completed");
      assert.equal((await save({ endDate: "2099-05-10" })).body.status, "active");
      const became = share(a.t, member), late = await end();
      assert.deepEqual([late.status, a.is().status, became()], [200, "active", "active"], got(late));
    }));
  }
  for (const [name, path] of [["", ""], [" of the settings", "/settings"]]) both(`the two missing halves of a draft${name}, saved at the same moment, make a trip of it`, async (on) => {
    const a = trip("draft", { title: "", destination_city: "" }), half = (body: Row) => call(a.owner, "PATCH", `/trips/${a.t}${path}`, body);
    const [late, first] = await during(on ? KERNEL : writes("trips"), () => half({ title: "Rome" }), () => half({ destinationCity: "Rome" }));
    assert.deepEqual([first.status, first.body.status], [200, "draft"], got(first));
    assert.deepEqual([late.status, late.body.status, a.is().status, a.is().title], [200, "planning", "planning", "Rome"], got(late));
  });
  it("a client that names the version it read is still told when the trip changed since", () => withKernel(true, async () => {
    const a = trip("active"), version = scalar(`SELECT version FROM trips WHERE id='${a.t}'`);
    const [late] = await during(KERNEL, () => call(a.owner, "PATCH", `/trips/${a.t}`, { startDate: "2099-05-01" }, { "if-match": String(version) }), () => a.say("cancel"));
    assert.deepEqual([late.status, late.body.reason, a.is().status], [409, "TRIP_VERSION_CONFLICT", "cancelled"], got(late));
  }));
  both("the same key again while the first request runs is one cancellation, one completion and one archiving", async (on) => {
    for (const [word, state] of [["cancel", "cancelled"], ["complete", "completed"], ["archive", "archived"]] as const) {
      const a = trip("active"), member = person("placeguest"), key = { "idempotency-key": randomUUID() };
      a.join(member);
      const [late, first] = await during(on ? KERNEL : writes("trips"), () => a.say(word, key), () => a.say(word, key));
      await settled();
      assert.deepEqual([first.status, late.status, late.body.status, late.body.idempotent], [200, 200, state, true], `${got(first)} ${got(late)}`);
      assert.equal(a.logged(`trip_${state}`), 1, `${word}: one entry`);
      assert.equal(pushed.filter((p) => p.includes(member) && p.includes(`"trip_${state}"`)).length, word === "cancel" ? 1 : 0, `${word}: pushes`);
    }
    const b = trip("active"), key = { "idempotency-key": randomUUID() }, drop = () => call(b.owner, "DELETE", `/trips/${b.t}`, undefined, key);
    if (on) {
      const [late, first] = await during(KERNEL, drop, drop);
      assert.deepEqual([first.status, late.status, b.is().status, b.logged("trip_deleted")], [204, 204, "archived", 1], got(late));
      const c = trip("active");
      const [other] = await during(KERNEL, () => call(c.owner, "DELETE", `/trips/${c.t}`), () => c.say("archive"));
      assert.deepEqual([other.status, c.is().status], [204, "archived"], got(other));
    }
  });
  it("a repeat ends what was started since and says the same about payments, while the trip is over", () => withKernel(true, async () => {
    // Whether a payment is still open cannot be read here, which each answer says in a header.
    exec("REVOKE EXECUTE ON FUNCTION trail_fare_pending_payers(uuid) FROM service_role");
    try { for (const word of ["cancel", "complete", "archive", "delete"]) {
      const a = trip("active"), member = person("placeguest"), key = { "idempotency-key": randomUUID() };
      a.join(member);
      const tap = () => word === "delete" ? call(a.owner, "DELETE", `/trips/${a.t}`, undefined, key) : a.say(word, key);
      let became: ReturnType<typeof share> = () => null;
      const [late, first] = await during(KERNEL, tap, async () => { const r = await tap(); became = share(a.t, member); return r; });
      assert.deepEqual([late.status, late.trail, became()], [first.status, word === "complete" ? null : "unknown", "stopped"], `${word}: ${got(late)}`);
      assert.equal(first.trail, late.trail, word);
    } } finally { exec("GRANT EXECUTE ON FUNCTION trail_fare_pending_payers(uuid) TO service_role"); }
  }));
  it("a late repeat of an ending leaves a trip alone that was opened again", () => withKernel(true, async () => {
    const a = trip("active"), member = person("placeguest"), key = { "idempotency-key": randomUUID() };
    a.join(member);
    assert.equal((await a.say("complete", key)).status, 200);
    assert.equal((await call(a.owner, "PATCH", `/trips/${a.t}`, { startDate: "2020-05-01", endDate: "2099-05-09" })).body.status, "active");
    const became = share(a.t, member), late = await a.say("complete", key);
    assert.deepEqual([late.status, late.body.error, a.is().status, became()], [409, "invalid_state_transition", "active", "active"], got(late));
  }));
  it("a key that another command used deletes nothing, and the answer says so", () => withKernel(true, async () => {
    const a = trip("active", { start_date: "2020-05-01", end_date: "2099-05-09" }), member = person("placeguest"), key = { "idempotency-key": randomUUID() };
    a.join(member);
    assert.equal((await call(a.owner, "PATCH", `/trips/${a.t}`, { title: "Other" }, key)).status, 200);
    const became = share(a.t, member), gone = await call(a.owner, "DELETE", `/trips/${a.t}`, undefined, key);
    assert.deepEqual([gone.status, a.is().status, became()], [409, "active", "active"], got(gone));
  }));
  it("a repeat that comes after the trip was changed again is told what is true now", () => withKernel(true, async () => {
    const a = trip("active"), key = { "idempotency-key": randomUUID() };
    const [late] = await during(KERNEL, () => a.say("cancel", key), async () => { assert.equal((await a.say("cancel", key)).status, 200); assert.equal((await a.say("archive")).status, 200); });
    assert.deepEqual([late.status, late.body.error, a.is().status], [409, "invalid_state_transition", "archived"], got(late));
  }));
  both("a trip is created once for one key, and another key or none makes another", async (on) => {
    const owner = person("placeowner"), key = { "idempotency-key": randomUUID() }, make = (headers: Record<string, string> = key, title = "Rome") =>
      call(owner, "POST", "/trips", { title, destinationCity: "Rome", startDate: "2099-05-01", endDate: "2099-05-09" }, headers);
    const mine = () => count(`trips WHERE owner_id='${owner}'`);
    const first = await make(), again = await make();
    assert.deepEqual([first.status, again.status, again.body.id, again.body.title, mine()], [201, 201, first.body.id, "Rome", 1], got(again));
    assert.equal(again.body.status, "upcoming");
    const twice = { "idempotency-key": randomUUID() };
    const [late, early] = await during(on ? KERNEL : writes("trips"), () => make(twice), () => make(twice));
    assert.deepEqual([early.status, late.status, late.body.id, mine()], [201, 201, early.body.id, 2], got(late));
    assert.equal((await make({ "idempotency-key": randomUUID() })).status, 201);
    assert.equal(mine(), 3);
    const stranger = person("placeowner"), theirs = await call(stranger, "POST", "/trips", { title: "Oslo", destinationCity: "Oslo" }, key);
    assert.deepEqual([theirs.status, theirs.body.title], [201, "Oslo"], got(theirs));
    assert.notEqual(theirs.body.id, first.body.id);
    await call(owner, "PATCH", `/trips/${first.body.id}`, { title: "Changed since" });
    assert.equal((await make()).body.title, "Changed since", "the trip as it is now");
    const bare = async () => { const res = await realFetch(`${origin}/trips`, { method: "POST", headers: { authorization: `Bearer ${owner}`, "content-type": "application/json" }, body: JSON.stringify({ title: "Rome", destinationCity: "Rome" }) }); return (await res.json() as Row).id as string; };
    assert.notEqual(await bare(), await bare());
  });
}

// ── Appeals ──────────────────────────────────────────────────────────────────

function appeals(withMigration: boolean) {
  const appeal = async (who: string, targetType: string, targetId: string) => {
    const made = await call(who, "POST", "/appeals", { targetType, targetId, reason: "Please look at this decision again, it was a mistake." });
    assert.equal(made.status, 201, got(made));
    return { id: made.body.id as string, approve: async () => {
      assert.equal((await call(admin, "PATCH", `/appeals/${made.body.id}`, { state: "under_review" })).status, 200);
      return call(admin, "PATCH", `/appeals/${made.body.id}`, { state: "approved", resolutionNote: "Upheld after a second look." });
    } };
  };
  both("an approved appeal about a hidden trip changes nothing on the trip, and says so", async () => {
    for (const state of ["planning", "upcoming", "active", "completed", "cancelled", "archived"]) {
      const a = trip(state, { visibility: "public" });
      const hidden = await call(admin, "POST", `/admin/trips/${a.t}/hide`, { reason: "Checked by a moderator" });
      assert.equal(hidden.status, 200, got(hidden));
      const approved = await (await appeal(a.owner, "trip", a.t)).approve();
      assert.deepEqual([approved.status, approved.body.restored, approved.body.reversalAction], [200, false, "trip_not_changed"], `${state}: ${got(approved)}`);
      assert.deepEqual([a.is().status, a.is().visibility], [state, "private"]);
    }
  });
  it("an appeal about somebody else's trip changes nothing and is not approved", () => withKernel(true, async () => {
    const a = trip("completed"), approved = await (await appeal(person("placeguest"), "trip", a.t)).approve();
    assert.ok(approved.status >= 400, got(approved));
    assert.equal(a.is().status, "completed");
  }));
  it("an upheld appeal gives back only the record of a trip that is over by its dates, whatever state is stored", () => withKernel(true, async () => {
    for (const state of ["planning", "upcoming", "active"]) {
      const a = trip(state, { start_date: "2020-05-01", end_date: "2020-05-09", timezone: "Pacific/Auckland" }), member = person("placeguest");
      a.join(member);
      assert.equal((await a.remove(member)).status, 200);
      const made = await appeal(member, "trip_membership", a.t), approved = await made.approve();
      assert.equal(approved.status, 200, got(approved));
      const access = () => rows<Row>(`SELECT permissions->>'access' AS access FROM trip_members WHERE trip_id='${a.t}' AND user_id='${member}'`)[0]?.access ?? null;
      // A database without 4473 knows only the stored state. It gives the place back as before, and none on an upcoming trip.
      const [action, kept] = withMigration ? ["trip_record_access_restored", "retained_record_only"] : state === "upcoming" ? ["restore_requires_policy", null] : ["trip_membership_restored", "membership"];
      assert.deepEqual([approved.body.reversalAction, access()], [action, kept], `${state}: ${got(approved)}`);
      const again = await call(admin, "POST", `/appeals/${made.id}/restoration/retry`);
      assert.deepEqual([again.status, access()], [200, kept], `${state}: ${got(again)}`);
    }
  }));
  if (withMigration) it("the kernel still takes the whole place from an earlier server on a trip that is over by its dates, and no record of one that is not", () => withKernel(true, async () => {
    for (const [end, access, reason] of [["2020-05-09", "membership", null], ["2020-05-09", "retained_record_only", null], ["2099-05-09", "membership", null], ["2099-05-09", "retained_record_only", "TRIP_RESTORE_ACCESS_MISMATCH"], [null, "retained_record_only", "TRIP_RESTORE_ACCESS_MISMATCH"]] as const) {
      const a = trip("active", end ? { start_date: "2020-05-01", end_date: end, timezone: "No/Such_Zone" } : {}), member = person("placeguest");
      a.join(member);
      assert.equal((await a.remove(member)).status, 200);
      const event = scalar(`SELECT event_id FROM trip_events WHERE trip_id='${a.t}' AND type='trip.participant_removed'`);
      const r = await adminRestoreTripParticipant(bridge.client as any, { tripId: a.t, userId: member, role: "member", access, appealId: randomUUID(), removalEventId: event!, adminActor: admin, reason: "upheld", idempotencyKey: randomUUID(), expectedVersion: null });
      assert.deepEqual([r.ok ? null : r.reason, a.place(member)], [reason, reason ? null : "member/accepted"], `${end} ${access}: ${JSON.stringify(r)}`);
    }
  }));
  if (withMigration) it("an upheld appeal gives back the place on a trip that has not begun", () => withKernel(true, async () => {
    for (const state of ["planning", "upcoming", "active"]) {
      const a = trip(state, state === "upcoming" ? { start_date: "2099-05-01", end_date: "2099-05-09" } : {}), member = person("placeguest");
      a.join(member);
      assert.equal((await a.remove(member)).status, 200);
      const made = await appeal(member, "trip_membership", a.t), approved = await made.approve();
      assert.deepEqual([approved.status, approved.body.reversalAction, a.place(member)], [200, "trip_membership_restored", "member/accepted"], `${state}: ${got(approved)}`);
      const again = await call(admin, "POST", `/appeals/${made.id}/restoration/retry`);
      assert.deepEqual([again.status, a.place(member)], [200, "member/accepted"], got(again));
    }
  }));
  else it("a kernel that does not know a trip before its start restores nothing and says that it is still owed", () => withKernel(true, async () => {
    const a = trip("upcoming"), member = person("placeguest");
    a.join(member);
    await a.remove(member);
    const approved = await (await appeal(member, "trip_membership", a.t)).approve();
    assert.deepEqual([approved.status, approved.body.restored, a.place(member)], [200, false, null], got(approved));
  }));
}

// ── The two structures, and the update itself ────────────────────────────────

for (const withMigration of [false, true]) {
  describe(`places on a trip, ${withMigration ? "with" : "without"} 4473`, { skip }, () => {
    const copy = `trip_places_${withMigration ? "with" : "without"}`;
    before(() => open(copy, withMigration));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    describe("requests to join", () => requests(withMigration));
    describe("invitations", invited);
    describe("places", () => places(withMigration));
    describe("states", states);
    describe("appeals", () => appeals(withMigration));
    if (withMigration) it("4473 can be applied twice, taken back and applied again, and keeps every row and the rest of the kernel", () => {
      const kernel = () => scalar("SELECT md5(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure))");
      const stored = () => scalar("SELECT md5(string_agg(m::text,',' ORDER BY m::text)) FROM trip_members m");
      const [now, people] = [kernel(), stored()];
      run(MIGRATION);
      assert.equal(kernel(), now);
      run(ROLLBACK);
      const without = kernel();
      assert.notEqual(without, now);
      assert.notEqual(psql(ROLLBACK).status, 0, "there is nothing left to take back");
      run(MIGRATION);
      assert.deepEqual([kernel(), stored()], [now, people]);
      const change = (from: string, to: string) => run(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure),$a$${from}$a$,$b$${to}$b$); END $x$`);
      // Another update changed the kernel elsewhere, before this one and after it: it stays, and is not in the way.
      const elsewhere = ["-- §3.1: CANCELLED and ARCHIVED are terminal.", "-- §3.1: CANCELLED and ARCHIVED are terminal, still."] as const;
      change(...elsewhere);
      const other = kernel();
      assert.notEqual(other, now);
      run(ROLLBACK);
      assert.notEqual(kernel(), without, "the other change is still there");
      run(MIGRATION);
      assert.equal(kernel(), other);
      change(elsewhere[1], elsewhere[0]);
      assert.equal(kernel(), now);
      // Somebody changed one of the two places since: neither file writes over it.
      change("IF v_member.status = 'left' AND NOT (v_payload ? 'invitation')", "IF v_member.status IN ('left') AND NOT (v_payload ? 'invitation')");
      const theirs = kernel();
      assert.notEqual(psql(MIGRATION).status, 0);
      assert.notEqual(psql(ROLLBACK).status, 0);
      assert.equal(kernel(), theirs);
      change("IF v_member.status IN ('left') AND NOT (v_payload ? 'invitation')", "IF v_member.status = 'left' AND NOT (v_payload ? 'invitation')");
      assert.equal(kernel(), now);
      assert.equal(scalar("SELECT has_function_privilege('authenticated','public.trip_kernel_execute(jsonb)','EXECUTE')"), "f");
    });
  });
}

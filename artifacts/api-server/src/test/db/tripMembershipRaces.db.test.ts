/**
 * What is read before a place on a trip, an invitation or a friend request is decided may be out of date, or unreadable,
 * when the decision is stored. Over HTTP through the real routes and PostgreSQL:
 *
 *   an approval        of an old request to join does not bring back somebody who left, declined or was removed at that moment
 *   two invitations    to the same person at once are one, and neither is answered with a server error
 *   a friend request   that could not be read is not said to be missing
 *   a copy of a trip   holds a place or an event once, also when two people had put it into the plan (4488)
 *
 * What concerns a place runs with the trip kernel off and on. `during` lets a second request finish at the moment the
 * first one is about to send the named statement, after everything it has read; nothing waits for a clock. Real: routes,
 * supabase-js, triggers, functions. PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped.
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
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = () => file("../../migrations/4488_trip_copy_each_place_once.sql");
const ROLLBACK = () => file("../../../../../db/rollback/2026-12-29-4488-trip-copy-each-place-once-rollback.sql");
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };
const snapshot = (what: string) => scalar(`SELECT ${what} FROM pg_proc f WHERE oid='public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)'::regprocedure`)!;
const installed = () => snapshot("position('-- 4488' IN prosrc)>0") === "t";

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", busy = 0;
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, unread: { at: RegExp; seen: number } | null = null, unknown: RegExp | null = null;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };
const copyOf = (name: string) => {
  onServer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${name}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(name));
};
const drop = (name: string) => { try { onServer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { useDatabase(null); } };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    if (unread && statements.some((s) => unread!.at.test(s))) { unread.seen += 1; throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }); }
    if (unknown && statements.some((s) => unknown!.test(s))) throw Object.assign(new Error("Could not find the function in the schema cache"), { code: "PGRST202" });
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
/** The database does not answer a statement that is `at` while `what` runs, however often the client library asks. */
async function unreadable(at: RegExp, what: () => Promise<Answer>): Promise<Answer> {
  unread = { at, seen: 0 };
  try { const answer = await what(); assert.ok(unread.seen > 0, `nothing was sent that is ${at}`); return answer; } finally { unread = null; }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string): Promise<void> {
  copyOf(copy);
  if (!installed()) run(MIGRATION());
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://trip-membership.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["trips-expansion", "trips", "requests", "friends"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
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
  drop(copy);
}

const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, key: string = randomUUID()): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": key },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));
const notices = (who: string, type: string) => count(`notifications WHERE user_id='${who}' AND event_type='${type}'`);

/** Runs `what` with the trip kernel on or off, and leaves the switch as the database had it. */
async function withKernel(on: boolean, what: () => Promise<void>): Promise<void> {
  const was = scalar("SELECT enabled FROM feature_flags WHERE flag='trip_kernel_enabled'"), set = (v: unknown) => { exec(`UPDATE feature_flags SET enabled=${v} WHERE flag='trip_kernel_enabled'`); invalidateFlagsCache(); };
  assert.ok(was, "trip_kernel_enabled is not in the database");
  try { set(on); await what(); await settled(); } finally { set(was.startsWith("t")); }
}
const both = (name: string, what: (on: boolean) => Promise<void>) => { for (const on of [false, true]) it(`${name}, ${on ? "with" : "without"} the kernel`, () => withKernel(on, () => what(on))); };

const KERNEL = /public\."trip_kernel_execute"/;
/** The mark that an approval sets on the request, after it has read the place and before it gives one. */
const CLAIM = /UPDATE public\."trip_join_requests"/;
/** The answer on the request, once the place is given. */
const CLOSE = /UPDATE public\."trip_join_requests"[^;]*"status":"approved"/;
/** The place that is written without the kernel. */
const PLACE = /public\."trip_legacy_role_change"|(UPDATE|INSERT INTO) public\."trip_members"/;

function trip(more: Row = {}) {
  const t = randomUUID(), owner = person("raceowner"), row: Row = { title: "Rome", destination_city: "Rome", status: "active", allow_join_requests: true, ...more };
  exec(`INSERT INTO trips(id,owner_id,${Object.keys(row).join(",")}) VALUES('${t}','${owner}',${Object.values(row).map((v) => typeof v === "string" ? `'${v}'` : String(v)).join(",")})`);
  exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${owner}','owner','accepted') ON CONFLICT DO NOTHING`);
  return {
    t, owner,
    place: (who: string) => rows<Row>(`SELECT role::text||'/'||status AS at FROM trip_members WHERE trip_id='${t}' AND user_id='${who}'`)[0]?.at as string | undefined,
    ask: async (who: string) => (await call(who, "POST", `/trips/${t}/join-request`, { message: "please" })).body.requestId as string,
    request: (id: string) => rows<Row>(`SELECT status,reviewed_at IS NOT NULL AS held FROM trip_join_requests WHERE id='${id}'`)[0],
    approve: (request: string, host = owner, key?: string) => call(host, "POST", `/trips/${t}/join-requests/${request}/approve`, undefined, key),
    invite: (who: string) => call(owner, "POST", `/trips/${t}/invite`, { userId: who }),
    add: (who: string, role?: string) => call(owner, "POST", `/trips/${t}/members`, { userId: who, role }),
    accept: (who: string) => call(who, "POST", `/trips/${t}/accept-invite`),
    leave: (who: string) => call(who, "POST", `/trips/${t}/leave`),
    decline: (who: string) => call(who, "POST", `/trips/${t}/decline-invite`),
    remove: (who: string) => call(owner, "DELETE", `/trips/${t}/members/${who}`),
    join: (who: string, role = "member") => exec(`INSERT INTO trip_members(trip_id,user_id,role,status,joined_at) VALUES('${t}','${who}','${role}','accepted',now())`),
    byLink: (who: string) => {
      const token = randomUUID();
      exec(`INSERT INTO trip_invite_links(id,trip_id,token,created_by,expires_at) VALUES('${randomUUID()}','${t}','${token}','${owner}',now()+interval '1 day')`);
      return call(who, "POST", `/trips/invite-link/${token}/accept`);
    },
  };
}

// ── An old request to join, and somebody who leaves ──────────────────────────

function approvals() {
  both("somebody who asked, joined by a link and leaves while the old request is approved stays away", async (on) => {
    // Before the approval marks the request and, with the kernel, also before it gives the place.
    for (const at of on ? [CLAIM, KERNEL] : [CLAIM]) {
      const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
      assert.equal((await a.byLink(guest)).status, 201);
      const [approved, left] = await during(at, () => a.approve(request), () => a.leave(guest));
      assert.equal(left.status, 200, got(left));
      assert.equal(a.place(guest), "member/left", `${at}: ${got(approved)}`);
      assert.ok(approved.status >= 400 && approved.status < 500, got(approved));
      await settled();
      assert.deepEqual(a.request(request), { status: "pending", held: false }, "nobody holds the request");
      assert.equal(notices(guest, "trip.join_approved"), 0);
      const again = await a.approve(request);
      assert.deepEqual([again.status, again.body.error, a.place(guest)], [409, "membership_inactive", "member/left"], got(again));
    }
  });
  it("an approval that finds the person on the trip writes no place, without the kernel", () => withKernel(false, async () => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
    assert.equal((await a.byLink(guest)).status, 201);
    meeting = { at: PLACE, go: async () => assert.fail("a place was written") };
    try { const r = await a.approve(request); assert.deepEqual([r.status, a.place(guest), a.request(request)!.status], [200, "member/accepted", "approved"], got(r)); } finally { meeting = null; }
  }));
  both("somebody who joins by a link and leaves again while the request is approved stays away", async (on) => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
    const [approved, left] = await during(on ? KERNEL : PLACE, () => a.approve(request), async () => { assert.equal((await a.byLink(guest)).status, 201); return a.leave(guest); });
    assert.equal(left.status, 200, got(left));
    assert.equal(a.place(guest), "member/left", got(approved));
    assert.equal(approved.status, 409, got(approved));
    assert.deepEqual(a.request(request), { status: "pending", held: false });
  });
  both("somebody who accepts an invitation and leaves again while the request is approved stays away", async (on) => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
    assert.equal((await a.invite(guest)).status, 201);
    const [approved, left] = await during(on ? KERNEL : PLACE, () => a.approve(request), async () => { const r = await a.accept(guest); assert.equal(r.status, 200, got(r)); return a.leave(guest); });
    assert.equal(left.status, 200, got(left));
    assert.equal(a.place(guest), "member/left", got(approved));
    assert.ok(approved.status >= 400 && approved.status < 500, got(approved));
  });
  // Here the row of the place is gone afterwards, and not only marked as ended. Each of them has asked, and has a place.
  const GONE: Record<string, (a: ReturnType<typeof trip>, guest: string) => Promise<{ by: string; go: () => Promise<Answer> }>> = {
    "declines the invitation": async (a, guest) => { assert.equal((await a.invite(guest)).status, 201); return { by: a.owner, go: () => a.decline(guest) }; },
    "whose invitation the organizer cancels": async (a, guest) => { assert.equal((await a.invite(guest)).status, 201); return { by: a.owner, go: () => a.remove(guest) }; },
    "whom the organizer removes": async (a, guest) => { const by = person("racecohost"); a.join(by, "co_host"); a.join(guest); return { by, go: () => a.remove(guest) }; },
  };
  /** The place is taken away `at` that moment of the approval. Nobody is put back, and the request is open for a new answer. */
  async function goneWhileApproved(who: string, at: RegExp, before = (_request: string) => {}): Promise<void> {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest), { by, go } = await GONE[who]!(a, guest);
    before(request);
    const [approved, gone] = await during(at, () => a.approve(request, by), go);
    assert.equal(gone.status, 200, got(gone));
    assert.equal(a.place(guest), undefined, `${at}: ${got(approved)}`);
    assert.ok(approved.status >= 400 && approved.status < 500, got(approved));
    await settled();
    assert.deepEqual(a.request(request), { status: "pending", held: false }, "nobody holds the request");
    assert.equal(notices(guest, "trip.join_approved"), 0);
  }
  for (const who of Object.keys(GONE)) {
    both(`somebody ${who} while the old request is approved is not put on the trip`, () => goneWhileApproved(who, CLAIM));
    // Without the kernel nothing is written for somebody who is a member already, so that moment is only there for the invited.
    if (who !== "whom the organizer removes") it(`somebody ${who} just before the place is given is not put on the trip, without the kernel`, () => withKernel(false, () => goneWhileApproved(who, PLACE)));
    it(`somebody ${who} just before the place is given is not put on the trip, with the kernel`, () => withKernel(true, () => goneWhileApproved(who, KERNEL)));
    both(`somebody ${who} while an approval that had stopped is finished is not put on the trip`, () => goneWhileApproved(who, CLAIM, (request) => exec(`UPDATE trip_join_requests SET reviewed_at=now()-interval '20 minutes' WHERE id='${request}'`)));
  }
  // The app sends the second tap with the key of the first. The kernel knows that key and answers as it did then, without writing.
  for (const invited of [false, true]) it(`a second tap on Approve does not say approved about somebody who was removed${invited ? " and invited again" : ""} after the first one had stopped, with the kernel`, () => withKernel(true, async () => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest), key = randomUUID();
    const stopped = await unreadable(CLOSE, () => a.approve(request, a.owner, key));
    assert.deepEqual([stopped.status, a.place(guest)], [500, "member/accepted"], got(stopped));
    assert.equal((await a.remove(guest)).status, 200);
    if (invited) assert.equal((await a.invite(guest)).status, 201);
    const second = await a.approve(request, a.owner, key);
    assert.deepEqual([second.status, second.body.error, a.place(guest)], [409, "invalid_state_transition", invited ? "invited/accepted" : undefined], got(second));
    await settled();
    assert.deepEqual([a.request(request)!.status, notices(guest, "trip.join_approved")], ["pending", 0], "the request is not answered, and nobody is told");
    const anew = await a.approve(request);
    assert.deepEqual([anew.status, a.place(guest), a.request(request)!.status], [200, "member/accepted", "approved"], got(anew));
  }));
  both("a second tap on Approve finishes the first one when the person is still on the trip", async () => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest), key = randomUUID();
    assert.equal((await unreadable(CLOSE, () => a.approve(request, a.owner, key))).status, 500);
    const second = await a.approve(request, a.owner, key);
    assert.deepEqual([second.status, a.place(guest), a.request(request)!.status], [200, "member/accepted", "approved"], got(second));
    await settled();
    assert.equal(notices(guest, "trip.join_approved"), 1);
  });
  it("a database that does not know the change of a role under the lock does not take somebody who declines for somebody new, without the kernel", () => withKernel(false, async () => {
    unknown = /trip_legacy_role_change/;
    try { await goneWhileApproved("declines the invitation", CLAIM); } finally { unknown = null; }
  }));
  it("a request is approved when the person has joined by themselves at that moment, without the kernel", () => withKernel(false, async () => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
    const [approved, joined] = await during(PLACE, () => a.approve(request), () => a.byLink(guest));
    assert.deepEqual([joined.status, approved.status, a.place(guest)], [201, 200, "member/accepted"], got(approved));
    assert.equal(a.request(request)!.status, "approved");
  }));
  both("a request of somebody new, of somebody invited and of somebody on the trip is approved as before", async () => {
    const a = trip(), [fresh, open, there] = [person("raceguest"), person("raceguest"), person("raceguest")];
    const asked = [await a.ask(fresh), await a.ask(open), await a.ask(there)];
    assert.equal((await a.invite(open)).status, 201);
    assert.equal((await a.byLink(there)).status, 201);
    for (const request of asked) { const r = await a.approve(request); assert.equal(r.status, 200, got(r)); }
    assert.deepEqual([fresh, open, there].map((who) => a.place(who)), Array(3).fill("member/accepted"));
    assert.deepEqual(asked.map((r) => a.request(r)!.status), Array(3).fill("approved"));
  });
  both("an old request of whoever organizes the trip by now does not take that from them", async () => {
    const a = trip(), request = randomUUID();
    exec(`INSERT INTO trip_join_requests(id,trip_id,user_id,status) VALUES('${request}','${a.t}','${a.owner}','pending')`);
    await a.approve(request);
    assert.equal(a.place(a.owner), "owner/accepted");
  });
  both("an old request of somebody who is a co-host by now is closed, and they stay co-host", async () => {
    const a = trip(), [cohost, promoted, viewer] = [person("racecohost"), person("racecohost"), person("raceguest")];
    const asked = [await a.ask(cohost), await a.ask(promoted), await a.ask(viewer)] as const;
    a.join(cohost, "co_host"); a.join(promoted); a.join(viewer, "viewer");
    const first = await a.approve(asked[0]), again = await a.approve(asked[0]);
    assert.deepEqual([first.status, a.place(cohost), a.request(asked[0])!.status], [200, "co_host/accepted", "approved"], got(first));
    assert.deepEqual([again.status, again.body.message], [409, "Request is already approved"], got(again));
    // Made a co-host after the approval had read the place.
    const [meanwhile] = await during(CLAIM, () => a.approve(asked[1]), async () => exec(`UPDATE trip_members SET role='co_host' WHERE trip_id='${a.t}' AND user_id='${promoted}'`));
    assert.deepEqual([meanwhile.status, a.place(promoted), a.request(asked[1])!.status], [200, "co_host/accepted", "approved"], got(meanwhile));
    const seen = await a.approve(asked[2]);
    assert.deepEqual([seen.status, a.place(viewer)], [200, "member/accepted"], got(seen));
    await settled();
    assert.deepEqual([cohost, promoted, viewer].map((who) => notices(who, "trip.join_approved")), [1, 1, 1], "each hears it once");
  });
  both("a co-host who leaves while their old request is approved stays away", async () => {
    const a = trip(), cohost = person("racecohost"), request = await a.ask(cohost);
    a.join(cohost, "co_host");
    const [approved, left] = await during(CLAIM, () => a.approve(request), () => a.leave(cohost));
    assert.equal(left.status, 200, got(left));
    assert.equal(a.place(cohost)?.split("/")[1], "left", got(approved));
    assert.ok(approved.status >= 400 && approved.status < 500, got(approved));
    await settled();
    assert.deepEqual([a.request(request), notices(cohost, "trip.join_approved")], [{ status: "pending", held: false }, 0]);
  });
  it("a database that does not know the change of a role under the lock approves an invited person as before", () => withKernel(false, async () => {
    const a = trip(), guest = person("raceguest"), request = await a.ask(guest);
    await a.invite(guest);
    unknown = /trip_legacy_role_change/;
    try { const r = await a.approve(request); assert.deepEqual([r.status, a.place(guest)], [200, "member/accepted"], got(r)); } finally { unknown = null; }
  }));
  both("whoever approves a request for a full trip is told that it is full, and the request stays open", async () => {
    const a = trip({ max_members: 2 }), guest = person("raceguest"), request = await a.ask(guest);
    a.join(person("raceguest"));
    const r = await a.approve(request);
    assert.deepEqual([r.status, r.body.reason, a.place(guest)], [409, "TRIP_PARTICIPANT_CAPACITY_REACHED", undefined], got(r));
    assert.deepEqual(a.request(request), { status: "pending", held: false });
  });
}

// ── The same person twice at once ────────────────────────────────────────────

function twice() {
  const SEAT = /INSERT INTO public\."trip_members"/;
  both("two invitations to a trip at once are one, and the second is told that the person is there", async (on) => {
    const a = trip(), guest = person("raceguest");
    const [late, first] = await during(on ? KERNEL : SEAT, () => a.invite(guest), () => a.invite(guest));
    assert.equal(first.status, 201, got(first));
    assert.deepEqual([late.status, late.body.error, late.body.reason], [409, "conflict", "TRIP_PARTICIPANT_ALREADY_EXISTS"], got(late));
    assert.equal(a.place(guest), "invited/accepted");
    await settled();
    assert.equal(notices(guest, "trip.invite_received"), 1);
  });
  both("the same person added twice at once is added once, and the second is told that the person is there", async (on) => {
    for (const role of ["member", "invited"]) {
      const a = trip(), guest = person("raceguest");
      const [late, first] = await during(on ? KERNEL : SEAT, () => a.add(guest, role), () => a.add(guest, role));
      assert.equal(first.status, 201, got(first));
      assert.deepEqual([late.status, late.body.error, late.body.reason], [409, "conflict", "TRIP_PARTICIPANT_ALREADY_EXISTS"], got(late));
      assert.equal(a.place(guest), `${role}/accepted`);
    }
  });
  both("whoever invites or adds somebody to a full trip is told that it is full", async () => {
    const a = trip({ max_members: 2 }), guest = person("raceguest");
    a.join(person("raceguest"));
    for (const r of [await a.invite(guest), await a.add(guest)]) assert.deepEqual([r.status, r.body.reason, a.place(guest)], [409, "TRIP_PARTICIPANT_CAPACITY_REACHED", undefined], got(r));
  });
  it("two invitations to a circle at once, after an earlier one had ended, are one, and both are told that it waits", async () => {
    for (const ended of ["cancelled", "declined"]) {
      const [host, guest] = [person("raceowner"), person("raceguest")], invite = () => call(host, "POST", "/circle-invites", { recipientId: guest });
      const id = (await invite()).body.inviteId as string;
      await settled();
      exec(`UPDATE circle_invites SET status='${ended}',responded_at=now()-interval '90 days' WHERE id='${id}'; DELETE FROM notifications WHERE user_id='${guest}'`);
      const [late, first] = await during(/UPDATE public\."circle_invites"/, invite, invite);
      assert.equal(first.status, 200, got(first));
      assert.deepEqual([late.status, late.body], [200, { inviteId: id, status: "pending", idempotent: true }], got(late));
      await settled();
      assert.ok(count(`notifications WHERE user_id='${guest}'`) <= 1, "not told twice");
    }
  });
  it("an invitation to a circle that was accepted at that moment is not said to wait", async () => {
    const [host, guest] = [person("raceowner"), person("raceguest")], invite = () => call(host, "POST", "/circle-invites", { recipientId: guest });
    const id = (await invite()).body.inviteId as string;
    exec(`UPDATE circle_invites SET status='cancelled' WHERE id='${id}'`);
    const [late] = await during(/UPDATE public\."circle_invites"/, invite, async () => { await invite(); const r = await call(guest, "POST", `/circle-invites/${id}/accept`); assert.equal(r.status, 200, got(r)); });
    assert.deepEqual([late.status, late.body.error, scalar(`SELECT status FROM circle_invites WHERE id='${id}'`)], [503, "degraded_unavailable", "accepted"], got(late));
  });
}

// ── What could not be read is not missing ────────────────────────────────────

function reads() {
  for (const door of ["profile", "inbox"]) for (const what of ["accept", "decline", "cancel"] as const) it(`${door}: ${what} of a friend request that cannot be read asks to try again, and then works`, async () => {
    const [x, y] = [person("raceasker"), person("raceasked")], id = (await call(x, "POST", `/users/${y}/friend-request`)).body.requestId as string;
    const answer = (request = id) => call(what === "cancel" ? x : y, "POST", door === "profile" ? `/friend-requests/${request}/${what}` : `/me/requests/friend_request/${request}/${what}`);
    const r = await unreadable(/FROM public\."friend_requests"/, () => answer());
    assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], got(r));
    assert.equal(scalar(`SELECT status FROM friend_requests WHERE id='${id}'`), "pending");
    const missing = await answer(randomUUID());
    assert.deepEqual([missing.status, missing.body.error], [404, "not_found"], got(missing));
    assert.equal((await answer()).status, 200);
  });
  it("a friend request to somebody whose profile cannot be read does not say that they do not exist", async () => {
    const [x, y] = [person("raceasker"), person("raceasked")], ask = (who = y) => call(x, "POST", `/users/${who}/friend-request`);
    const r = await unreadable(new RegExp(`FROM public\\."profiles".*${y}`, "s"), () => ask());
    assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], got(r));
    assert.equal((await ask(randomUUID())).status, 404);
    assert.ok((await ask()).status < 300);
  });
  it("a repeated removal from a circle that cannot be looked up is not said to be about somebody who was never in it", async () => {
    const [host, guest] = [person("raceowner"), person("raceguest")], id = (await call(host, "POST", "/circle-invites", { recipientId: guest })).body.inviteId as string;
    assert.equal((await call(guest, "POST", `/circle-invites/${id}/accept`)).status, 200);
    const remove = () => call(host, "DELETE", `/circles/${host}/members/${guest}`);
    assert.equal((await remove()).status, 200);
    const r = await unreadable(/FROM public\."circle_invites"/, remove);
    assert.deepEqual([r.status, r.body.error], [503, "degraded_unavailable"], got(r));
    assert.equal((await remove()).status, 200);
  });
}

// ── A copy of a trip ─────────────────────────────────────────────────────────

/** Two members put the same place and the same event into the plan for themselves, and both show it to the trip later. */
function shared() {
  const a = trip({ timezone: "Europe/Rome" }), friend = person("raceguest"), museum = randomUUID(), garden = randomUUID(), concert = randomUUID();
  a.join(friend);
  for (const p of [museum, garden]) exec(`INSERT INTO places(id,name,normalized_name,city,status) VALUES('${p}','Place ${p}','place ${p}','Rome','active')`);
  exec(`INSERT INTO events(id,host_id,title,city,state,visibility,starts_at,ends_at) VALUES('${concert}','${a.owner}','Concert','Rome','open','public',now()+interval '1 day',now()+interval '2 days')`);
  const add = (who: string, type: string, source: string) => {
    const id = randomUUID();
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,source_type,source_id,privacy_scope,location_is_private) VALUES('${id}','${a.t}','${who}','Mine','${type}','${source}','private',true)`);
    return id;
  };
  const items = { museum: add(a.owner, "place", museum), museumToo: add(friend, "place", museum), concert: add(a.owner, "event", concert), concertToo: add(friend, "event", concert), garden: add(friend, "place", garden) };
  exec(`UPDATE trip_plan_items SET privacy_scope='crew',location_is_private=false,visibility='members',plan_scope='all_crew' WHERE trip_id='${a.t}'`);
  const version = Number(scalar(`SELECT version FROM trips WHERE id='${a.t}'`)), send = (word: string, body: Row) => call(friend, "POST", `/trips/${a.t}/continuity/${word}`, { version, ...body });
  return { ...a, friend, items, all: Object.values(items), sources: { museum: `place ${museum}`, garden: `place ${garden}`, concert: `event ${concert}` },
    offered: async () => (await call(friend, "GET", `/trips/${a.t}/continuity`)).body.places.map((p: Row) => p.item) as string[],
    copy: (command: string, chosen: string[]) => send("copy", { command, items: chosen }), exported: (chosen: string[]) => send("export", { items: chosen }) };
}
const planOf = (t: string) => rows<Row>(`SELECT source_type||' '||source_id AS source FROM trip_plan_items WHERE trip_id='${t}' AND removed_at IS NULL ORDER BY sort_order`).map((x) => x.source as string);

function copies() {
  it("a copy holds each place and event once when two people had shared it, and the same tap again is the same copy", () => withKernel(true, async () => {
    const a = shared(), command = randomUUID();
    assert.deepEqual((await a.offered()).sort(), [...a.all].sort(), "all of them can be chosen");
    const made = await a.copy(command, a.all);
    assert.equal(made.status, 200, got(made));
    assert.deepEqual([made.body.replayed, planOf(made.body.trip)], [false, [a.sources.museum, a.sources.concert, a.sources.garden]]);
    assert.deepEqual((await a.copy(command, a.all)).body, { trip: made.body.trip, replayed: true });
    assert.equal(count(`trips WHERE owner_id='${a.friend}'`), 1);
    const less = await a.copy(command, [a.items.museum]);
    assert.deepEqual([less.status, less.body.error], [409, "conflict"], "another choice under the same key");
    assert.equal(planOf(a.t).length, 5, "the plan it came from is as it was");
  }));
  it("a copy keeps the order in which the places were chosen", () => withKernel(true, async () => {
    const a = shared(), made = await a.copy(randomUUID(), [a.items.garden, a.items.museumToo, a.items.concert, a.items.museum]);
    assert.equal(made.status, 200, got(made));
    assert.deepEqual(planOf(made.body.trip), [a.sources.garden, a.sources.museum, a.sources.concert]);
  }));
  it("an export lists what was chosen, as before", () => withKernel(true, async () => {
    const a = shared(), r = await a.exported(a.all);
    assert.deepEqual([r.status, r.body.places?.length], [200, 5], got(r));
  }));
}

describe("places, invitations and friend requests that change meanwhile", { skip }, () => {
  const copy = `trip_membership_races_${process.pid}`;
  before(() => open(copy));
  after(() => close(copy));
  beforeEach(() => _resetRateLimit());
  describe("an old request to join", approvals);
  describe("twice at once", twice);
  describe("what could not be read", reads);
  describe("a copy of a trip", copies);
});

describe("4488 itself", { skip }, () => {
  const copy = `trip_copy_file_${process.pid}`, text = () => snapshot("md5(pg_get_functiondef(f.oid))");
  before(() => { copyOf(copy); if (installed()) run(ROLLBACK()); });
  after(() => drop(copy));
  it("goes on twice, off, and on again, and leaves the earlier text behind", () => {
    const before = text();
    run(MIGRATION());
    const now = text();
    assert.notEqual(now, before);
    run(MIGRATION());
    assert.equal(text(), now);
    run(ROLLBACK());
    assert.equal(text(), before);
    assert.match(psql(ROLLBACK()).stderr, /4488 is not installed/);
    run(MIGRATION());
    assert.equal(text(), now);
  });
  it("writes over no text that it does not know, and only the server may copy", () => {
    if (!installed()) run(MIGRATION());
    const may = (role: string) => scalar(`SELECT has_function_privilege('${role}','public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)','EXECUTE')`);
    assert.deepEqual(["anon", "authenticated", "service_role"].map(may), ["f", "f", "t"]);
    run("DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.trip_place_snapshot(uuid,uuid,bigint,uuid[],uuid)'::regprocedure),'Copied itinerary','Copied trip'); END $x$");
    const theirs = text();
    assert.match(psql(MIGRATION()).stderr, /PRECONDITION FAILED \(4488\)/);
    assert.match(psql(ROLLBACK()).stderr, /undo what changed it later first/);
    assert.equal(text(), theirs);
  });
});

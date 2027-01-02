/**
 * What a server that stopped, or a role that ended, left undone is finished: the seat of somebody who left goes to the
 * queue when they leave again, whoever got a place is on the list of attendees when they answer again, everybody who waited
 * for an event without a limit is offered a place and told of it, and a helper whose role ended is out of the event's chat.
 * And a trip's Memory opens also when two of its photos stand first.
 *
 * Over HTTP through the real routes and PostgreSQL, on a copy of the database this suite is given. `stoppedAfter` lets
 * nothing reach the database once the named statement is stored, as when the server stops there. PostgREST is
 * postgrestSqlBridge. Synthetic people; the copy is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { _setTestFetch } from "../../lib/push.js";
import { _setTestServiceClient, getServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

process.env.SESSION_SECRET ??= "event-places-suite-secret"; // the server does not start without one
process.env.EVENT_WAITLIST_SWEEP_STARTUP_DELAY_MS = "1"; // read when the sweeper is loaded, below
const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

const copy = `event_places_${process.pid}`;
let pool: pg.Pool, server: Server, origin = "", busy = 0;
let stopAt: RegExp | null = null, stopped = false, meeting: { at: RegExp; go: () => Promise<unknown> } | null = null;
let sweeper: typeof import("../../lib/eventWaitlistSweeper.js");
const signedIn: Record<string, string> = {};
const pushed: string[] = []; // the phones that a push was sent to
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (stopped) throw new Error("the server has stopped");
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    busy += 1;
    const c = await pool.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      if (stopAt && statements.some((s) => stopAt!.test(s))) stopped = true;
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); busy -= 1; }
  },
};

/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}
/** The server stops as soon as the statement `at` is stored, and is there again afterwards. */
async function stoppedAfter(at: RegExp, act: () => Promise<Answer>): Promise<void> {
  stopAt = at;
  try { await act(); await settled(); assert.ok(stopped, `${at} was never stored`); } finally { stopAt = null; stopped = false; invalidateFlagsCache(); }
}
/** Lets `second` happen when `first` is about to send the statement `at`. */
async function during(at: RegExp, first: () => Promise<Answer>, second: () => Promise<Answer>): Promise<[Answer, Answer]> {
  let other: Promise<Answer> | undefined;
  meeting = { at, go: () => (other = second()) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${got(mine)}`);
  return [mine, await other];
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
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
const count = (sql: string) => Number(scalar(`SELECT count(*) FROM ${sql}`));

function event(limit: number | null = null, startsIn = "3 days") {
  const e = randomUUID(), host = person("evhost"), guest = person("evguest"), at = `/events/${e}`;
  exec(`INSERT INTO events(id,host_id,title,state,visibility,starts_at,max_attendees,waitlist_enabled,chat_enabled) VALUES('${e}','${host}','Walk','open','public',now()+interval '${startsIn}',${limit ?? "NULL"},true,true);
    INSERT INTO event_roles(event_id,user_id,role) VALUES('${e}','${host}','host')`);
  return { e, host, guest, at,
    rsvp: (who: string) => call(who, "POST", `${at}/rsvp`, { status: "going" }),
    state: () => scalar(`SELECT state FROM events WHERE id='${e}'`),
    counted: () => Number(scalar(`SELECT going_count FROM events WHERE id='${e}'`)),
    offers: (who?: string) => count(`event_waitlist WHERE event_id='${e}' AND offer_expires_at>now()${who ? ` AND user_id='${who}'` : ""}`),
    /** People who wait, and whom nobody has offered a place. */
    queue: (n: number) => Array.from({ length: n }, (_, i) => { const who = person("evwaits"); exec(`INSERT INTO event_waitlist(event_id,user_id,position) VALUES('${e}','${who}',${i + 1})`); return who; }),
    /** The event has a call, and this person is in it. */
    calls: (who: string) => { const id = randomUUID(); exec(`INSERT INTO call_sessions(id,call_type,context_type,context_id,room_name,started_by,status,started_at,connected_at) VALUES('${id}','group_voice','event','${e}','${id}','${who}','active',now(),now());
      INSERT INTO call_participants(call_id,user_id,role,status,joined_at) VALUES('${id}','${who}','speaker','joined',now())`); },
    /** Is this person in the list of attendees, and in the event's call? */
    listed: (who: string) => [count(`event_attendees WHERE event_id='${e}' AND user_id='${who}'`), count(`call_participants p JOIN call_sessions s ON s.id=p.call_id WHERE s.context_id::text='${e}' AND p.user_id='${who}' AND p.status='joined'`)],
    inChat: (who: string) => count(`message_thread_members WHERE user_id='${who}' AND left_at IS NULL AND thread_id=(SELECT chat_thread_id FROM events WHERE id='${e}')`) === 1 };
}
type Event = ReturnType<typeof event>;

describe("what a stopped server or an ended role left undone", { skip }, () => {
  before(async () => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    exec(["events_enabled", "events_chat_enabled", "events_waitlist_enabled", "memory_from_own_media_enabled"].map((flag) =>
      `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
    pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
    globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
    _setTestFetch((async (_url: unknown, init?: RequestInit) => {
      const sent = [JSON.parse(String(init?.body ?? "[]"))].flat().map((message: Row) => String([message.to].flat()[0]));
      pushed.push(...sent);
      return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: randomUUID() })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    https.request = (() => { throw new Error("no other computer"); }) as any;
    _setTestServiceClient(makeBridge(engine, { url: "https://event-places.invalid", tokens: () => signedIn }).client);
    invalidateFlagsCache();
    sweeper = await import("../../lib/eventWaitlistSweeper.js");
    const app = express();
    app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
    for (const name of ["events", "memories"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
    app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(async () => {
    await settled();
    server?.closeAllConnections();
    if (server) await new Promise((ok) => server.close(ok));
    _setTestServiceClient(null as any);
    _setTestFetch(null);
    globalThis.fetch = realFetch;
    https.request = realHttps;
    await pool?.end();
    try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
  });

  for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"]] as const) {
    it(`leaving again with ${method} ${path} gives the seat away that the first request left behind`, async () => {
      for (const waits of [true, false]) {
        const t = event(1), leave = () => call(t.guest, method, `${t.at}/${path}`);
        assert.equal((await t.rsvp(t.guest)).status, 200);
        t.calls(t.guest);
        assert.deepEqual(t.listed(t.guest), [1, 1], "in the list of attendees and in the call");
        const next = person("evnext");
        if (waits) assert.equal((await t.rsvp(next)).status, 202);
        await stoppedAfter(/leave_event/, leave);
        assert.deepEqual([count(`event_rsvps WHERE event_id='${t.e}'`), t.offers(), t.state(), t.counted()], [0, 0, "waitlist", 1], "the first request stored that they left, and nothing after it");
        const again = await leave();
        assert.deepEqual([again.status, again.body], [200, { ok: true }], got(again));
        await settled();
        assert.deepEqual([t.offers(next), t.state(), t.counted()], waits ? [1, "waitlist", 0] : [0, "open", 0]);
        assert.deepEqual(t.listed(t.guest), [0, 0], "neither in the list of attendees nor in the call");
      }
    });
  }

  it("leaving at the same time as a request that stopped takes the person off the list too", async () => {
    for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"]] as const) {
      const t = event(1), leave = () => call(t.guest, method, `${t.at}/${path}`);
      assert.equal((await t.rsvp(t.guest)).status, 200);
      const [mine] = await during(/leave_event/, leave, async () => { await stoppedAfter(/leave_event/, leave); return { status: 0, body: {} }; });
      assert.deepEqual([mine.status, ...t.listed(t.guest), t.state(), t.counted()], [200, 0, 0, "open", 0], `${method} ${path} ${got(mine)}`);
    }
  });
  it("removing a guest again finishes what the first request left behind", async () => {
    const t = event(1), next = person("evnext"), remove = () => call(t.host, "DELETE", `${t.at}/attendees/${t.guest}`);
    assert.equal((await t.rsvp(t.guest)).status, 200);
    assert.equal((await call(t.guest, "POST", `${t.at}/chat/join`)).status, 200);
    assert.equal((await t.rsvp(next)).status, 202);
    t.calls(t.guest);
    await stoppedAfter(/event_manage_rsvp/, remove);
    assert.deepEqual([...t.listed(t.guest), t.inChat(t.guest), t.offers(next)], [1, 1, true, 0], "only the answer is gone");
    const again = await remove();
    assert.deepEqual([again.status, ...t.listed(t.guest), t.inChat(t.guest), t.offers(next), t.counted()], [200, 0, 0, false, 1, 0], got(again));
  });
  for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"], ["DELETE", "attendees"]] as const) {
    it(`every free place is offered when ${method} ${path} is asked again while another place is still on offer`, async () => {
      for (const others of [1, 0]) { // how many leave before, without a stop
        const t = event(2), second = person("evguest"), byHost = path === "attendees";
        const leave = (who: string) => call(byHost ? t.host : who, method, `${t.at}/${path}${byHost ? `/${who}` : ""}`);
        for (const who of [t.guest, second]) assert.equal((await t.rsvp(who)).status, 200);
        const waits = [person("evwaits"), person("evwaits"), person("evwaits")], offers = () => waits.map((who) => t.offers(who));
        for (const who of waits) assert.equal((await t.rsvp(who)).status, 202);
        if (others) assert.equal((await leave(t.guest)).status, 200); else await stoppedAfter(/leave_event|event_manage_rsvp/, () => leave(t.guest));
        assert.deepEqual(offers(), [others, 0, 0]);
        await stoppedAfter(/leave_event|event_manage_rsvp/, () => leave(second));
        assert.deepEqual([count(`event_rsvps WHERE event_id='${t.e}'`), ...offers()], [0, others, 0, 0], "both have left, and nobody was offered the second place");
        for (const time of [1, 2]) {
          const again = await leave(second);
          assert.equal(again.status, 200, got(again));
          await settled();
          assert.deepEqual([...offers(), t.state(), t.counted()], [1, 1, 0, "waitlist", 0], `asked again ${time}, left before ${others}`);
        }
        assert.deepEqual(waits.map((who) => count(`notifications WHERE user_id='${who}' AND event_type='event.waitlist_offer'`)), [1, 1, 0], "each was told once");
      }
    });
  }
  const claims = (t: Event) => new RegExp(`claim_waitlist_seat.*${t.e}`, "s");
  for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"], ["DELETE", "attendees"]] as const) {
    it(`two guests who go at the same moment with ${method} ${path} leave two places, and both are offered`, async () => {
      for (const order of ["one just before the other makes its offer", "both at once"]) {
        const t = event(2), second = person("evguest"), byHost = path === "attendees";
        const leave = (who: string) => call(byHost ? t.host : who, method, `${t.at}/${path}${byHost ? `/${who}` : ""}`);
        for (const who of [t.guest, second]) assert.equal((await t.rsvp(who)).status, 200);
        const waits = [person("evwaits"), person("evwaits"), person("evwaits")];
        for (const who of waits) assert.equal((await t.rsvp(who)).status, 202);
        const both = order === "both at once" ? await Promise.all([leave(t.guest), leave(second)]) : await during(claims(t), () => leave(t.guest), () => leave(second));
        assert.deepEqual(both.map((a) => a.status), [200, 200], both.map(got).join());
        await settled();
        assert.deepEqual([...waits.map((who) => t.offers(who)), t.state(), t.counted()], [1, 1, 0, "waitlist", 0], order);
        assert.deepEqual(waits.map((who) => count(`notifications WHERE user_id='${who}' AND event_type='event.waitlist_offer'`)), [1, 1, 0], "each was told once");
      }
    });
    it(`whoever is taken out again with ${method} ${path} is out of the call and the chat before the place is offered`, async () => {
      const t = event(1), byHost = path === "attendees", leave = () => call(byHost ? t.host : t.guest, method, `${t.at}/${path}${byHost ? `/${t.guest}` : ""}`);
      assert.equal((await t.rsvp(t.guest)).status, 200);
      assert.equal((await call(t.guest, "POST", `${t.at}/chat/join`)).status, 200);
      const next = person("evnext");
      assert.equal((await t.rsvp(next)).status, 202);
      t.calls(t.guest);
      await stoppedAfter(/leave_event|event_manage_rsvp/, leave);
      const there = () => [...t.listed(t.guest), t.inChat(t.guest)];
      assert.deepEqual(there(), [1, 1, true], "only the answer is gone");
      let then: unknown;
      const [again] = await during(claims(t), leave, async () => { then = there(); return { status: 0, body: {} }; });
      assert.deepEqual([again.status, then, t.offers(next)], [200, [0, 0, false], 1], got(again));
    });
  }
  it("accepting an offer again gives the next free place to the queue, as the first request would have", async () => {
    for (const stops of [false, true]) {
      const t = event(1), accept = (who: string) => call(who, "POST", `${t.at}/waitlist/accept`);
      assert.equal((await t.rsvp(t.guest)).status, 200);
      const waits = [person("evwaits"), person("evwaits"), person("evwaits")], offers = () => waits.map((who) => t.offers(who));
      for (const who of waits) assert.equal((await t.rsvp(who)).status, 202);
      assert.equal((await call(t.host, "PATCH", t.at, { maxAttendees: 3 })).status, 200);
      await settled();
      assert.deepEqual([...offers(), t.state()], [1, 0, 0, "waitlist"], "two places are free, and one is offered");
      if (stops) {
        await stoppedAfter(new RegExp(`accept_waitlist_seat.*${t.e}`, "s"), () => accept(waits[0]!));
        assert.deepEqual([...offers(), t.state()], [0, 0, 0, "waitlist"], "the place is taken, and nothing after it is done");
      }
      for (const time of stops ? [1, 2] : [1]) {
        const answer = await accept(waits[0]!);
        assert.deepEqual([answer.status, answer.body.status], [200, "going"], got(answer));
        await settled();
        assert.deepEqual([...offers(), t.state(), t.counted()], [0, 1, 0, "waitlist", 2], `stopped ${stops}, asked ${time}`);
      }
    }
  });
  it("saying again after the start that one can't come finishes what the first request left behind", async () => {
    const t = event(), no = () => call(t.guest, "POST", `${t.at}/rsvp`, { status: "cant_go" });
    assert.equal((await t.rsvp(t.guest)).status, 200);
    t.calls(t.guest);
    exec(`UPDATE events SET state='started',starts_at=now()-interval '1 hour' WHERE id='${t.e}'`);
    await stoppedAfter(/INSERT INTO public\."event_rsvps"/, no);
    assert.deepEqual([...t.listed(t.guest), t.counted()], [1, 1, 1], "only the answer is stored");
    const again = await no();
    assert.deepEqual([again.status, ...t.listed(t.guest), t.counted(), t.state()], [200, 0, 0, 0, "started"], got(again));
  });
  it("whoever answers Going again while their place is still being ended stays on the list", async () => {
    for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"], ["DELETE", "attendees"]] as const) for (const repeated of [false, true]) {
      const t = event(), byHost = path === "attendees", leave = () => call(byHost ? t.host : t.guest, method, `${t.at}/${path}${byHost ? `/${t.guest}` : ""}`);
      assert.equal((await t.rsvp(t.guest)).status, 200);
      if (repeated) await stoppedAfter(/leave_event|event_manage_rsvp/, leave);
      const [left, back] = await during(/DELETE FROM public\."event_attendees"/, leave, () => t.rsvp(t.guest));
      assert.deepEqual([left.status, back.status, t.listed(t.guest)[0]], [200, 200, 1], `${method} ${path} repeated ${repeated} ${got(left)}`);
    }
  });

  // Every way to a place, with the statement that gives it, and what there has to be before it.
  const CLOSED = /UPDATE public\."events".*"state"/s;
  const doors: Record<string, { gives: RegExp | ((t: Event) => RegExp); ready?: (t: Event) => string; ask: (t: Event, ready: string) => Promise<Answer>; startedToo?: true }> = {
    "POST rsvp": { gives: /INSERT INTO public\."event_rsvps"/, ask: (t) => t.rsvp(t.guest) },
    "POST join": { gives: /INSERT INTO public\."event_rsvps"/, ask: (t) => call(t.guest, "POST", `${t.at}/join`), startedToo: true },
    "POST waitlist/accept": { gives: (t) => new RegExp(`accept_waitlist_seat.*${t.e}`, "s"), ask: (t) => call(t.guest, "POST", `${t.at}/waitlist/accept`),
      ready: (t) => { exec(`INSERT INTO event_waitlist(event_id,user_id,position,offer_expires_at) VALUES('${t.e}','${t.guest}',1,now()+interval '20 hours'); UPDATE events SET state='waitlist' WHERE id='${t.e}'`); return ""; } },
    "POST invites/accept": { gives: /INSERT INTO public\."event_rsvps"/, ask: (t, invite) => call(t.guest, "POST", `${t.at}/invites/${invite}/accept`),
      ready: (t) => { const id = randomUUID(); exec(`INSERT INTO event_invites(id,event_id,inviter_id,invitee_id,status) VALUES('${id}','${t.e}','${t.host}','${t.guest}','pending');
        INSERT INTO event_activity_log(event_id,actor_id,action,metadata) VALUES('${t.e}','${t.host}','user_invited','{"inviteeId":"${t.guest}"}')`); return id; } },
    "PATCH requests": { gives: /seat_approved_guest/, ask: (t) => call(t.host, "PATCH", `${t.at}/requests/${t.guest}`, { action: "approve" }),
      ready: (t) => { exec(`INSERT INTO event_join_requests(event_id,user_id,status) VALUES('${t.e}','${t.guest}','pending')`); return ""; } },
  };
  for (const [door, { gives, ready, ask, startedToo }] of Object.entries(doors)) {
    it(`whoever got the last place with ${door} is on the list when the same is asked again`, async () => {
      for (const [stop, at] of [["the place is given", gives], ["the event is closed for others", CLOSED]] as const) for (const started of startedToo ? [false, true] : [false]) {
        if (at === CLOSED && door === "POST waitlist/accept") continue; // it is closed before
        const t = event(1), given = ready?.(t) ?? "", place = () => [scalar(`SELECT status FROM event_rsvps WHERE event_id='${t.e}' AND user_id='${t.guest}'`), t.listed(t.guest)[0]];
        await stoppedAfter(typeof at === "function" ? at(t) : at, () => ask(t, given));
        assert.deepEqual(place(), ["going", 0], `stopped when ${stop}`);
        if (started) exec(`UPDATE events SET state='started',starts_at=now()-interval '1 hour' WHERE id='${t.e}'`);
        const again = await ask(t, given);
        assert.deepEqual([again.status, ...place(), t.counted(), t.state()], [200, "going", 1, 1, started ? "started" : "waitlist"], `stopped when ${stop}, started ${started}: ${got(again)}`);
      }
    });
  }
  it("whoever leaves while they answer Going again is not on the list", async () => {
    const t = event(1);
    await stoppedAfter(CLOSED, () => t.rsvp(t.guest));
    const [again, left] = await during(/INSERT INTO public\."event_attendees"/, () => t.rsvp(t.guest), () => call(t.guest, "DELETE", `${t.at}/rsvp`));
    assert.deepEqual([again.status, left.status, count(`event_rsvps WHERE event_id='${t.e}'`), t.listed(t.guest)[0]], [200, 200, 0, 0], got(again));
  });

  /** One pass of the sweeper as the server runs it, until `done` or for twenty seconds. */
  async function sweepUntil(done: () => boolean): Promise<void> {
    sweeper.startEventWaitlistSweeper();
    try { for (const until = Date.now() + 20_000; !done() && Date.now() < until;) await settled(); } finally { sweeper.stopEventWaitlistSweeper(); await settled(); }
  }
  /** One whole pass. */
  const sweepOnce = () => { const before = sweeper.getSweepStatus().lastRunAt; return sweepUntil(() => sweeper.getSweepStatus().lastRunAt !== before); };
  const told = (who: string) => count(`notifications WHERE user_id='${who}' AND event_type='event.waitlist_offer'`);
  /** Time passes: the offers of this event were made two minutes earlier. */
  const later = (t: Event) => exec(`UPDATE event_waitlist SET offer_expires_at=offer_expires_at-interval '2 minutes' WHERE event_id='${t.e}'`);
  const phone = (who: string) => { const token = `ExponentPushToken[${who}]`; exec(`INSERT INTO notification_devices(user_id,push_token) VALUES('${who}','${token}')`); return () => pushed.filter((to) => to === token).length; };
  for (const [method, path] of [["DELETE", "rsvp"], ["POST", "leave"], ["DELETE", "attendees"]] as const) {
    it(`whoever is offered a place with ${method} ${path} is told once, also when the server stops before the notice`, async () => {
      const t = event(1), next = person("evnext"), pushes = phone(next), byHost = path === "attendees";
      const leave = () => call(byHost ? t.host : t.guest, method, `${t.at}/${path}${byHost ? `/${t.guest}` : ""}`);
      assert.equal((await t.rsvp(t.guest)).status, 200);
      assert.equal((await t.rsvp(next)).status, 202);
      await stoppedAfter(new RegExp(`claim_waitlist_seat.*${t.e}`, "s"), leave);
      assert.deepEqual([t.offers(next), told(next), pushes()], [1, 0, 0], "the offer is stored, and nothing after it");
      assert.equal((await leave()).status, 200);
      await sweepOnce();
      assert.equal(told(next), 0, "an offer made just now is left to the request that made it");
      later(t);
      for (const pass of [1, 2]) {
        await sweepOnce();
        assert.deepEqual([t.offers(next), told(next), pushes()], [1, 1, 1], `after pass ${pass}`);
      }
      const offer = scalar(`SELECT offer_expires_at FROM event_waitlist WHERE event_id='${t.e}'`);
      assert.equal(count(`notifications WHERE user_id='${next}' AND expires_at='${offer}' AND action_url='/event/${t.e}'`), 1, "the notice is about this offer");
    });
  }
  it("a late notice goes only to somebody who can still take the offer and was not told of it", async () => {
    const offered = () => { const t = event(1), who = person("evoffer"); exec(`INSERT INTO event_waitlist(event_id,user_id,position,offer_expires_at) VALUES('${t.e}','${who}',1,date_trunc('milliseconds',now()+interval '20 hours'))`); return { t, who }; };
    const open = offered(), again = offered(), known = offered(), begun = offered(), off = offered(), blocked = offered(), over = offered();
    exec(`UPDATE events SET starts_at=now()-interval '1 hour' WHERE id='${begun.t.e}'; UPDATE events SET state='cancelled' WHERE id='${off.t.e}'`);
    exec(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${blocked.t.host}','${blocked.who}')`);
    exec(`UPDATE event_waitlist SET offer_expires_at=now()+interval '1 second' WHERE event_id='${over.t.e}'`); exec("SELECT pg_sleep(1.1)");
    // Told by a server that gave its notice any id; and told of an earlier offer for the same event, which is not this one.
    const notice = (o: typeof open, sooner = "0") => exec(`INSERT INTO notifications(user_id,category,event_type,title,body,metadata,expires_at)
      SELECT user_id,'plans','event.waitlist_offer','x','x',jsonb_build_object('eventId',event_id,'offerExpiresAt',to_char((offer_expires_at-interval '${sooner}') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),offer_expires_at-interval '${sooner}' FROM event_waitlist WHERE event_id='${o.t.e}'`);
    notice(known); notice(again, "3 hours");
    await sweepOnce();
    assert.deepEqual([open, again, known, begun, off, blocked, over].map((o) => told(o.who)), [1, 2, 1, 0, 0, 0, 0]);
  });
  it("two servers that tell somebody of the same offer at the same time write one notice, and a new offer gets its own", async () => {
    const { notifyWaitlistOffer } = await import("../../routes/events.js"), t = event(1), who = person("evoffer");
    const tell = (hours: number) => notifyWaitlistOffer(getServiceClient(), t.e, who, new Date(Math.floor(Date.now() / 3_600_000 + hours) * 3_600_000).toISOString());
    assert.deepEqual([(await Promise.all([tell(20), tell(20)])).sort(), told(who)], [[false, true], 1]);
    assert.deepEqual([await tell(30), told(who)], [true, 2]);
  });
  it("everybody who waited is offered a place when the server stops while it makes the offers", async () => {
    const t = event(1);
    assert.equal((await t.rsvp(t.guest)).status, 200);
    const waiting = [person("evwaits"), person("evwaits"), person("evwaits")];
    for (const who of waiting) assert.equal((await t.rsvp(who)).status, 202);
    await stoppedAfter(new RegExp(`claim_waitlist_seat.*${t.e}`, "s"), () => call(t.host, "PATCH", t.at, { maxAttendees: null }));
    assert.deepEqual([t.state(), t.offers()], ["open", 1], "one was offered a place, and then the server stopped");
    later(t);
    // The same with a limit: only as many as places are free, and then newcomers wait behind the others.
    const limited = event(3), behind = limited.queue(3);
    exec(`INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${limited.e}','${limited.guest}','going')`);
    // One that has begun, one that is full and one that takes no answers stay as they are.
    const begun = event(null, "-1 hour"), full = event(1), closed = event();
    for (const other of [begun, full, closed]) other.queue(1);
    exec(`UPDATE events SET state='full' WHERE id='${full.e}'; UPDATE events SET rsvp_closed=true WHERE id='${closed.e}'`);
    await sweepUntil(() => t.offers() === 3 && limited.offers() === 2 && limited.state() === "waitlist");
    assert.deepEqual([t.offers(), t.state()], [3, "open"]);
    assert.deepEqual([...behind.map((who) => limited.offers(who)), limited.state()], [1, 1, 0, "waitlist"]);
    assert.deepEqual([begun, full, closed].map((other) => [other.offers(), other.state()]), [[0, "open"], [0, "full"], [0, "open"]]);
    assert.deepEqual(waiting.map(told), [1, 1, 1], "each was told once, also the one whose offer was stored when the server stopped");
  });
  it("nobody in the queue of an open event is offered a place while the waitlist is switched off", async () => {
    const t = event(), before = sweeper.getSweepStatus().lastRunAt;
    t.queue(1);
    exec("UPDATE feature_flags SET enabled=false WHERE flag='events_waitlist_enabled'"); invalidateFlagsCache();
    try { await sweepUntil(() => sweeper.getSweepStatus().lastRunAt !== before); } finally { exec("UPDATE feature_flags SET enabled=true WHERE flag='events_waitlist_enabled'"); invalidateFlagsCache(); }
    assert.equal(t.offers(), 0);
  });

  const ends = {
    "DELETE cohosts": (t: Event, who: string) => call(t.host, "DELETE", `${t.at}/cohosts/${who}`),
    "DELETE roles": (t: Event, who: string) => call(t.host, "DELETE", `${t.at}/roles/${who}`),
    "POST roles": (t: Event, who: string) => call(t.host, "POST", `${t.at}/roles`, { userId: who, role: "moderator" }),
  };
  const cohost = async (t: Event) => { const who = person("evhelper"), r = await call(t.host, "POST", `${t.at}/cohosts`, { userId: who }); assert.equal(r.status, 201, got(r)); return who; };
  const join = (t: Event, who: string) => call(who, "POST", `${t.at}/chat/join`);
  for (const [door, end] of Object.entries(ends)) {
    it(`a co-host whose role ends with ${door} is out of the chat, unless they are coming`, async () => {
      const t = event(), helper = await cohost(t), coming = await cohost(t), stays = await cohost(t);
      assert.equal((await t.rsvp(coming)).status, 200);
      for (const who of [t.host, helper, coming, stays]) assert.equal((await join(t, who)).status, 200);
      assert.deepEqual([helper, coming, stays].map(t.inChat), [true, true, true]);
      for (const who of [helper, coming]) assert.equal((await end(t, who)).status, 200);
      assert.deepEqual([helper, coming, stays, t.host].map(t.inChat), [false, true, true, true]);
      assert.equal((await join(t, helper)).status, 403);
    });
    it(`a co-host whose role ends with ${door} while they open the chat is not in it`, async () => {
      const t = event(), helper = await cohost(t);
      assert.equal((await join(t, t.host)).status, 200);
      const [opened, ended] = await during(/INSERT INTO public\."message_thread_members"/, () => join(t, helper), () => end(t, helper));
      assert.deepEqual([ended.status, opened.status, t.inChat(helper)], [200, 403, false], got(opened));
    });
  }
  it("removing a co-host again takes them out of the chat when the first request did not get that far", async () => {
    const t = event(), helper = await cohost(t);
    for (const who of [t.host, helper]) assert.equal((await join(t, who)).status, 200);
    await stoppedAfter(/event_remove_cohost/, () => ends["DELETE cohosts"](t, helper));
    assert.equal(t.inChat(helper), true, "only the role is gone");
    const again = await ends["DELETE cohosts"](t, helper);
    assert.deepEqual([again.status, t.inChat(helper)], [200, false], got(again));
  });

  it("the Memory of a trip opens when two of its photos stand first, with the one that was there first", async () => {
    const owner = person("memowner"), crew = person("memcrew"), trip = randomUUID(), photo = (n: number) => `https://photos.example/${trip}/${n}.jpg`;
    exec(`INSERT INTO trips(id,owner_id,title,start_date,end_date,destination_city,destination_country) VALUES('${trip}','${owner}','Rome',current_date-10,current_date-5,'Rome','Italy');
      INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${trip}','${crew}','member','accepted') ON CONFLICT DO NOTHING`);
    const made = await call(owner, "POST", `/trips/${trip}/memory`, {}), memory = made.body.memory?.id;
    assert.equal(made.status, 201, got(made));
    exec(`UPDATE memories SET state='published',visibility='public' WHERE id='${memory}'`);
    const cover =async (who: string) => { const r = await call(who, "GET", `/trips/${trip}/memory`); assert.equal(r.status, 200, got(r)); return r.body.memory.cover?.mediaUrl ?? null; };
    assert.deepEqual([await cover(owner), await cover(crew)], [null, null]);
    for (const n of [1, 2]) {
      const post = randomUUID();
      exec(`INSERT INTO posts(id,author_id,content,visibility,media_urls) VALUES('${post}','${owner}','x','public',ARRAY['${photo(n)}'])`);
      const saved = await call(owner, "POST", `/memories/${memory}/items/from-post`, { postId: post });
      assert.equal(saved.status, 201, got(saved));
      assert.deepEqual([await cover(owner), await cover(crew)], [photo(1), photo(1)], `with ${n}`);
    }
    assert.equal(count(`memory_items WHERE memory_id='${memory}' AND position=0`), 2);
    // The crew gets the first one that they may see.
    exec(`UPDATE memory_items SET visibility='only_me' WHERE memory_id='${memory}' AND media_url='${photo(1)}'`);
    assert.deepEqual([await cover(owner), await cover(crew)], [photo(1), photo(2)]);
  });
});

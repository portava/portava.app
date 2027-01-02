/**
 * Circles, "Locate friends", blocks, follows, trust and the saved location: a decision holds when two answers meet, and
 * the same tap again gets the same answer. Over HTTP through the real routes and PostgreSQL, on two structures:
 *
 *   without 4479   a copy of the database this suite is given, with 4479 taken out where it is installed
 *   with 4479      the same checks, and those that only the database can hold
 *
 * The third part looks at 4479 itself: rows that are there, a second run, texts it does not know, sessions that wait
 * for each other, and the way back. `during` lets a second request finish at the moment the first one is about to send
 * the named statement, after everything it has read. Nothing waits for a clock. Synthetic people; the copies are dropped.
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
import { getWhosAround } from "../../compass/CompassSocialEngine.js";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { CURRENT_CONSENT_VERSION } from "../../lib/circleAccessGuard.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { APPROVALS } from "../../lib/deletion/approvals.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { executeAccountDeletion } from "../../services/accountDeletion/AccountDeletionService.js";
import { _setRulingsForTest, rulingsToday } from "../../services/accountDeletion/approvedRulings.js";
import { revokeModerationTrustConsequences } from "../../services/trust/TrustAdminService.js";
import { COUNTERPARTY_METADATA_KEY } from "../../services/trust/TrustEventService.js";
import { runGamingDetectionScan } from "../../services/trust/TrustGamingDetectionService.js";
import { interruptionHarness } from "../helpers/accountDeletionInterruption.js";
import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = () => file("../../migrations/4479_circle_follow_trust_decisions.sql");
const rollback = () => file("../../../../../db/rollback/2026-12-28-4479-circle-follow-trust-decisions-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.follow_pair_not_blocked()') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", admin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refusal: { at: RegExp; left: number } | null = null;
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
async function during<A, B>(at: RegExp, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  let other: Promise<B> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
/** The database refuses the statement `at` the next `times` times while `what` runs. */
async function refusing<T>(at: RegExp, times: number, what: () => Promise<T>): Promise<T> {
  refusal = { at, left: times };
  try { const answer = await what(); await settled(); assert.ok(refusal.left < times, `nothing was sent that is ${at}`); return answer; } finally { refusal = null; }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  copyOf(copy);
  if (withMigration !== installed()) run(withMigration ? migration() : rollback());
  exec(["find_your_circle_enabled", "locate_friends_enabled", "trust_engine_enabled", "trust_gaming_detection_enabled"].map((flag) =>
    `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`).join("\n"));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://circle-trust.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["circle", "locateFriends", "blocks", "follows", "friends", "requests", "location", "trust-admin"]) app.use("/api", (await import(`../../routes/${name}.js`)).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.message ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  admin = person("trustadmin");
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
  drop(copy);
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
const count = (from: string) => Number(scalar(`SELECT count(*) FROM ${from}`));
const notices = (who: string) => count(`notifications WHERE user_id='${who}'`);
/** The same request twice: both answers are the same good one, and the second tells nobody anything. */
async function twice(send: () => Promise<Answer>, told: string[] = []): Promise<Answer> {
  const first = await send(); await settled();
  const after = told.map(notices);
  const second = await send(); await settled();
  assert.deepEqual([second.status, second.body], [first.status, first.body]);
  assert.ok(first.status < 300, JSON.stringify(first));
  assert.deepEqual(told.map(notices), after, "nobody hears of it a second time");
  return first;
}

/** A trip that is going on; the first person owns it. */
function trip(...members: string[]): string {
  const t = randomUUID();
  exec(`INSERT INTO trips(id,title,destination_city,owner_id,start_date,end_date) VALUES('${t}','Rome','Rome','${members[0]}',current_date-1,current_date+3);
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES ${members.map((m, i) => `('${t}','${m}','${i ? "member" : "owner"}','accepted')`).join(",")} ON CONFLICT(trip_id,user_id) DO NOTHING`);
  return t;
}

function cases(migrated: boolean) {
  // ── Circles ────────────────────────────────────────────────────────────────

  /** Two people of one trip who let each other see where they checked in. */
  async function circle() {
    const [a, b] = [person("circlehost"), person("circlefriend")] as [string, string], t = trip(a, b), base = `/circle/contexts/trip/${t}`;
    for (const u of [a, b]) assert.equal((await call(u, "PATCH", "/circle/settings", { globalEnabled: true, visibilityMode: "venue_checkin", consentVersion: CURRENT_CONSENT_VERSION })).status, 200);
    exec(`UPDATE circle_visibility_settings SET global_enabled=true,trip_sharing_default='venue_checkin',event_sharing_default='venue_checkin' WHERE user_id IN ('${a}','${b}')`);
    return { a, b, t, checkIn: (venueLabel: string, checkinType = "arrived") => call(a, "POST", `${base}/check-in`, { checkinType, venueLabel }),
      phoneLocked: () => call(a, "POST", "/circle/pause-on-session-end"), present: (status: string) => call(a, "POST", `${base}/presence`, { status, venueLabel: "Cafe One", statusLabel: "At Cafe One" }),
      help: () => call(a, "POST", `${base}/need-help`, { note: "Lost" }),
      seen: async () => ((await call(b, "GET", `${base}/members`)).body.members ?? []).filter((m: Row) => m.userId === a).map((m: Row) => [m.status, m.venueLabel ?? null]),
      labels: async () => ((await call(b, "GET", `${base}/members`)).body.members ?? []).filter((m: Row) => m.userId === a).map((m: Row) => m.statusLabel ?? null),
      around: async () => JSON.stringify((await getWhosAround(bridge.client, b, new Set())).people), own: async () => (await call(a, "GET", `${base}/my-presence`)).body,
      over: () => exec(`UPDATE trips SET start_date=current_date-9,end_date=current_date-3 WHERE id='${t}'`),
      row: () => one(`SELECT status,venue_label,expires_at::text FROM circle_presence WHERE user_id='${a}' AND context_id='${t}'`),
      point: (method: string, venueLabel?: string, who = a) => call(who, method, `${base}/meeting-point`, venueLabel ? { venueLabel } : undefined),
      points: () => rows(`SELECT venue_label FROM circle_meeting_points WHERE context_id='${t}' AND is_active ORDER BY created_at`).map((r) => r.venue_label) };
  }

  it("a check-in and a call for help stay when the app goes to the background; only a live presence is paused", async () => {
    const c = await circle();
    assert.equal((await c.checkIn("Cafe One")).status, 201);
    assert.deepEqual([(await c.phoneLocked()).status, c.row().status], [200, "arrived"]);
    assert.deepEqual(await c.seen(), [["arrived", "Cafe One"]]);
    assert.equal((await c.help()).status, 200);
    await c.phoneLocked();
    assert.equal(c.row().status, "needs_help");
    exec(`UPDATE circle_presence SET status='active',venue_label='Cafe One',updated_at=now()-interval '1 minute' WHERE user_id='${c.a}'`);
    const told = notices(c.b), paused = await c.phoneLocked();
    await settled();
    assert.equal(c.row().status, "paused");
    assert.deepEqual((await c.seen()).map(([, label]: string[]) => label), [null], "where somebody is stays with them while they are paused");
    const again = await c.phoneLocked();
    await settled();
    assert.equal(again.status, paused.status);
    assert.ok(notices(c.b) - told <= 1, "one pause, one notice at most");
  });

  it("while somebody is paused, neither the circle nor Compass hears where they are", async () => {
    const c = await circle();
    exec(`UPDATE trips SET status='active' WHERE id='${c.t}'`);
    await c.checkIn("Cafe One");
    assert.equal((await c.present("active")).status, 200);
    assert.match(await c.around(), /Cafe One.*Cafe One/);
    assert.deepEqual(await c.labels(), ["At Cafe One"]);
    await new Promise((ok) => setTimeout(ok, 5));
    assert.deepEqual([(await c.phoneLocked()).body, c.row().status], [{ paused: 1 }, "paused"]);
    assert.equal(await c.around(), "[]");
    assert.deepEqual([await c.labels(), (await c.own()).statusLabel], [[null], "At Cafe One"], "their own words stay readable for themselves");
  });

  it("a pause that comes late leaves a live presence that was renewed", async () => {
    const c = await circle();
    await c.present("active");
    exec(`UPDATE circle_presence SET updated_at=now()-interval '1 minute' WHERE user_id='${c.a}'`);
    const [late] = await during(/UPDATE public\."circle_presence"/, c.phoneLocked, async () => { await new Promise((ok) => setTimeout(ok, 5)); return c.present("active"); });
    assert.deepEqual([late.body, c.row().status], [{ paused: 0 }, "active"]);
  });

  it("a pause that comes late leaves the newer check-in and tells nobody of a pause", async () => {
    const c = await circle();
    await c.checkIn("Cafe One");
    exec(`UPDATE circle_presence SET status='active',updated_at=now()-interval '1 minute' WHERE user_id='${c.a}'`);
    const audits = count(`circle_audit_events WHERE actor_user_id='${c.a}' AND event_type='presence_paused'`);
    const [late] = await during(/UPDATE public\."circle_presence"/, c.phoneLocked, () => c.checkIn("Hotel", "safe"));
    await settled();
    assert.equal(late.status, 200);
    assert.deepEqual(await c.seen(), [["safe", "Hotel"]]);
    assert.equal(count(`circle_audit_events WHERE actor_user_id='${c.a}' AND event_type='presence_paused'`), audits, "nothing was paused, so nothing is recorded as paused");
  });

  it("a check-in and a call for help end with the trip, as a live presence does", async () => {
    const c = await circle();
    for (const send of [() => c.present("active"), () => c.checkIn("Hotel"), () => c.help()]) {
      exec(`UPDATE circle_presence SET expires_at=NULL WHERE user_id='${c.a}'`);
      assert.ok((await send()).status < 300);
      assert.equal(scalar(`SELECT p.expires_at = ((t.end_date + interval '1 day 23 hours 59 minutes 59 seconds') AT TIME ZONE 'UTC') FROM circle_presence p JOIN trips t ON t.id=p.context_id WHERE p.user_id='${c.a}'`), "t");
    }
    exec(`UPDATE circle_presence SET expires_at=now()-interval '1 day' WHERE user_id='${c.a}'`);
    assert.deepEqual(await c.seen(), []);
    await c.checkIn("New venue");
    assert.deepEqual(await c.seen(), [["arrived", "New venue"]], "the end was moved with the trip");
    // An end that cannot be read now is not taken away.
    const end = c.row().expires_at;
    await refusing(/end_date/, 9, () => c.checkIn("Another"));
    assert.equal(c.row().expires_at, end);
  });

  it("a status on a trip without a last day ends after a day, also one from before that rule", async () => {
    const c = await circle(), day = () => scalar(`SELECT expires_at BETWEEN now()+interval '23 hours 59 minutes' AND now()+interval '24 hours' FROM circle_presence WHERE user_id='${c.a}'`);
    exec(`UPDATE trips SET end_date=NULL WHERE id='${c.t}'`);
    for (const send of [() => c.checkIn("Hotel"), () => c.present("active")]) { assert.ok((await send()).status < 300); assert.equal(day(), "t"); }
    assert.equal((await c.seen()).length, 1);
    exec(`UPDATE circle_presence SET expires_at=NULL,last_seen_at=now()-interval '1 day' WHERE user_id='${c.a}'`);
    assert.deepEqual([await c.seen(), (await c.own()).presenceAbsent, await c.around()], [[], true, "[]"], "an old row without an end");
    assert.equal((await call(c.a, "POST", `/circle/contexts/trip/${c.t}/presence`, {})).status, 400, "nothing goes on without a new choice");
    assert.deepEqual(await c.seen(), []);
  });

  it("on a trip without a last day a call for help does not end by itself, and the place beside it does", async () => {
    const c = await circle(), other = await circle();
    exec(`UPDATE trips SET end_date=NULL WHERE id IN ('${c.t}','${other.t}')`);
    const aged = (who: string, since: string) => exec(`UPDATE circle_presence SET last_seen_at=now()-interval '${since}' WHERE user_id='${who}'`);
    await c.checkIn("Cafe One");
    assert.equal((await c.help()).status, 200);
    assert.deepEqual([c.row().expires_at, await c.seen()], [null, [[null, "Cafe One"]]], "the place they shared stays with the call");
    exec(`UPDATE circle_presence SET status_label='At Cafe One' WHERE user_id='${c.a}'`);
    assert.equal((await c.own()).statusLabel, "At Cafe One");
    aged(c.a, "25 hours");
    assert.deepEqual([(await c.own()).status, (await c.own()).statusLabel, await c.seen()], ["needs_help", null, [[null, null]]]);
    // A second call does not bring the ended place back.
    assert.equal((await c.help()).status, 200);
    assert.deepEqual([(await c.own()).status, c.row().venue_label, await c.seen()], ["needs_help", null, [[null, null]]]);
    assert.equal((await c.own()).statusLabel, null);
    // The clean-up takes what is over and leaves the call.
    await other.checkIn("Hotel");
    exec(`UPDATE circle_presence SET expires_at=NULL WHERE user_id='${other.a}'`);
    aged(c.a, "3 days"); aged(other.a, "3 days");
    const secret = process.env.INTERNAL_API_SECRET;
    process.env.INTERNAL_API_SECRET = "local";
    try { assert.equal((await realFetch(`${origin}/circle/internal/cleanup-presence`, { method: "POST", headers: { "x-internal-secret": "local" } })).status, 200); }
    finally { if (secret === undefined) delete process.env.INTERNAL_API_SECRET; else process.env.INTERNAL_API_SECRET = secret; }
    assert.deepEqual([c.row()?.status, other.row()], ["needs_help", undefined]);
  });

  it("a call for help gives the place that was shared before it no more time, also when the ended place cannot be taken away first", async () => {
    const c = await circle();
    exec(`UPDATE trips SET end_date=NULL WHERE id='${c.t}'`);
    const later = (hours: number) => exec(`UPDATE circle_presence SET last_seen_at=last_seen_at-interval '${hours} hours',expires_at=expires_at-interval '${hours} hours' WHERE user_id='${c.a}'`);
    await c.checkIn("Cafe One");
    later(23);
    assert.equal((await c.help()).status, 200);
    assert.deepEqual(await c.seen(), [[null, "Cafe One"]], "its time is not over");
    later(2);
    assert.deepEqual([await c.seen(), (await c.own()).status], [[[null, null]], "needs_help"]);
    await c.checkIn("Cafe Two");
    later(25);
    assert.deepEqual([await c.seen(), c.row().venue_label], [[], "Cafe Two"], "over, and still in the row");
    assert.equal((await refusing(/UPDATE public\."circle_presence"/, 1, () => c.help())).status, 200);
    assert.deepEqual([c.row(), await c.seen()], [{ status: "needs_help", venue_label: null, expires_at: null }, [[null, null]]]);
  });

  it("a call for help after the trip or event is over stays in the caller's own status", async () => {
    const c = await circle();
    c.over();
    for (const before of ["DELETE FROM circle_presence", "UPDATE circle_presence SET status='arrived',expires_at=now()-interval '1 day'"]) {
      exec(`${before} WHERE user_id='${c.a}'`);
      assert.equal((await c.help()).status, 200);
      assert.deepEqual([(await c.own()).status, c.row()], ["needs_help", { status: "needs_help", venue_label: null, expires_at: null }]);
    }
    const [host, guest] = [person("eventhost"), person("eventguest")] as [string, string], e = randomUUID();
    exec(`SET session_replication_role=replica; INSERT INTO events(id,title,host_id,starts_at,ends_at) VALUES('${e}','Dinner','${host}',now()-interval '6 hours',now()-interval '150 minutes');
      INSERT INTO event_rsvps(event_id,user_id,status) VALUES('${e}','${guest}','going') ON CONFLICT DO NOTHING; INSERT INTO event_attendees(event_id,user_id) VALUES('${e}','${guest}') ON CONFLICT DO NOTHING`);
    assert.equal((await call(guest, "POST", `/circle/contexts/event/${e}/need-help`, { note: "Lost" })).status, 200);
    assert.equal((await call(guest, "GET", `/circle/contexts/event/${e}/my-presence`)).body.status, "needs_help");
    assert.equal(notices(host), 1);
    // A check-in is over then, and the answer does not say that the circle sees it.
    const late = await c.checkIn("Hotel");
    assert.deepEqual([late.status, late.body.presenceUpdated, await c.seen()], [201, false, []]);
  });

  it("the same new meeting point twice at once is one point and one notice", async () => {
    const c = await circle(), send = () => c.point("POST", "Gate 1"), once = await circle();
    await once.point("POST", "Gate 1"); await settled();
    const [slow, quick] = await during(/INSERT INTO public\."circle_meeting_points"|circle_meeting_point_decide/, send, send);
    await settled();
    assert.deepEqual([slow.status, quick.status, slow.body.venueLabel, c.points()], [201, 201, "Gate 1", ["Gate 1"]], JSON.stringify([slow, quick]));
    assert.equal(notices(c.b), notices(once.b), "as many as for one");
  });

  it("one meeting point: two set at once, the same one twice, a change and a removal", async () => {
    const c = await circle();
    const [slow, quick] = await during(/INSERT INTO public\."circle_meeting_points"|circle_meeting_point_decide/, () => c.point("POST", "Gate 1"), () => c.point("POST", "Gate 2"));
    await settled();
    assert.equal(quick.status, 201);
    assert.ok([201, 409].includes(slow.status), JSON.stringify(slow));
    assert.equal(c.points().length, 1);
    assert.equal(slow.status === 409 ? "Gate 2" : "Gate 1", c.points()[0], "who is told that it is set is right");
    if (migrated) assert.deepEqual([slow.status, c.points()], [409, ["Gate 2"]], "the later decision stands");
    assert.equal((await c.point("PATCH", "Gate 4")).status, 200);
    assert.deepEqual(c.points(), ["Gate 4"]);
    await twice(() => c.point("PATCH", "Gate 4"), [c.b]);
    await twice(() => c.point("POST", "Gate 5"), [c.b]);
    await twice(() => c.point("DELETE"));
    assert.deepEqual(c.points(), []);
    assert.equal((await c.point("PATCH", "Gate 6")).status, 404);
  });

  it("a meeting point that cannot be read is an error and never 'there is none'", async () => {
    const c = await circle(), get = (who: string) => c.point("GET", undefined, who), read = /FROM public\."circle_meeting_points"/;
    assert.deepEqual([(await get(c.a)).status, (await get(c.a)).body], [200, { meetingPoint: null }], "there is none yet");
    await c.point("POST", "Gate 1");
    const [late] = await during(/UPDATE public\."circle_meeting_points"|circle_meeting_point_decide/, () => c.point("PATCH", "Gate 2"), () => c.point("POST", "Gate 3"));
    assert.deepEqual([late.status, c.points()], [409, ["Gate 3"]]);
    // The app asks now what is there. It keeps its card on an error, and empties it when it hears that there is none.
    for (const who of [c.a, c.b]) {
      const unread = await refusing(read, 99, () => get(who));
      assert.deepEqual([unread.status, unread.body.error, "meetingPoint" in unread.body], [500, "db_error", false], JSON.stringify(unread));
      assert.equal((await get(who)).body.meetingPoint?.venueLabel, "Gate 3");
    }
    await c.point("DELETE");
    assert.deepEqual([(await get(c.a)).status, (await get(c.a)).body], [200, { meetingPoint: null }], "a removed one is none");
  });

  if (migrated) it("a removal and a new meeting point: the one that was asked last stands", async () => {
    const c = await circle();
    await c.point("POST", "Gate 1");
    const decide = /circle_meeting_point_decide/;
    const [set] = await during(decide, () => c.point("POST", "Gate 2"), () => c.point("DELETE"));
    assert.deepEqual([set.status, c.points()], [409, []]);
    await c.point("POST", "Gate 3");
    const [removed] = await during(decide, () => c.point("DELETE"), () => c.point("POST", "Gate 4"));
    assert.deepEqual([removed.status, c.points()], [409, ["Gate 4"]]);
    const [changed] = await during(decide, () => c.point("PATCH", "Gate 5"), () => c.point("PATCH", "Gate 6"));
    assert.deepEqual([changed.status, c.points()], [409, ["Gate 6"]]);
  });

  if (!migrated) it("two meeting points that are both active from before can be changed and removed", async () => {
    const c = await circle();
    exec([1, 2].map((n) => `INSERT INTO circle_meeting_points(context_type,context_id,host_user_id,venue_label,is_active,created_at) VALUES('trip','${c.t}','${c.a}','Old ${n}',true,now()-interval '${3 - n} hours')`).join(";"));
    const changed = await c.point("PATCH", "Gate 9");
    assert.deepEqual([changed.status, changed.body.venueLabel], [200, "Gate 9"]);
    assert.deepEqual((await c.point("GET", undefined, c.b)).body.meetingPoint?.venueLabel ?? (await c.point("GET", undefined, c.b)).body.venueLabel, "Gate 9");
    assert.equal((await c.point("DELETE")).status, 200);
    assert.deepEqual(c.points(), []);
  });

  // ── Locate friends ─────────────────────────────────────────────────────────

  function friends() {
    const [a, b] = [person("locatea"), person("locateb")] as [string, string], t = trip(a, b);
    return { a, b, t, start: (u: string) => call(u, "POST", "/locate-friends/sessions", { groupScopeKind: "trip", groupScopeId: t, ttlMinutes: 60, ceiling: "precise" }),
      publish: (u: string, s: string) => call(u, "POST", `/locate-friends/sessions/${s}/position`, { rung: "network_location", precision: "precise", lat: 10.123456, lng: 20.654321, observedAt: Date.now() }),
      leave: (u: string, s: string) => call(u, "DELETE", `/locate-friends/sessions/${s}/membership`), read: (u: string, s: string) => call(u, "GET", `/locate-friends/sessions/${s}`),
      openOnes: () => count(`locate_friends_sessions WHERE group_scope_id='${t}' AND ended_at IS NULL`) };
  }
  const idOf = (r: Answer): string => r.body.session?.id ?? r.body.sessionId;

  it("two friends who start at the same moment are in one session and see each other", async () => {
    const f = friends();
    const [x, y] = await during(/INSERT INTO public\."locate_friends_sessions"/, () => f.start(f.a), () => f.start(f.b));
    assert.deepEqual([x.status < 300, y.status < 300, idOf(x)], [true, true, idOf(y)]);
    assert.equal(f.openOnes(), 1);
    assert.equal(count(`locate_friends_members WHERE session_id='${idOf(x)}' AND left_at IS NULL`), 2);
    assert.equal((await f.publish(f.b, idOf(y))).status, 200);
    assert.match(JSON.stringify((await f.read(f.a, idOf(x))).body), /10\.123456/);
    assert.equal(idOf(await f.start(f.a)), idOf(x));
    exec(`UPDATE locate_friends_sessions SET started_at=now()-interval '2 hours',expires_at=now()-interval '1 minute' WHERE id='${idOf(x)}'`);
    const next = await f.start(f.a);
    assert.ok(next.status < 300 && idOf(next) !== idOf(x), "a session that is over does not stand in the way of a new one");
  });

  it("a position that arrives after somebody left is not stored and is not shown when they come back", async () => {
    const f = friends(), s = idOf(await f.start(f.a));
    await f.start(f.b);
    const [late, left] = await during(/INSERT INTO public\."locate_friends_positions"/, () => f.publish(f.a, s), () => f.leave(f.a, s));
    assert.deepEqual([late.status, left.status, count(`locate_friends_positions WHERE session_id='${s}' AND user_id='${f.a}'`)], [403, 200, 0]);
    // One that slipped through before is older than the moment they came back.
    exec(`INSERT INTO locate_friends_positions(session_id,user_id,lat,lng,precision,rung,observed_at,written_at,expires_at) VALUES('${s}','${f.a}',10.123456,20.654321,'precise','network_location',now()-interval '1 minute',now()-interval '1 minute',now()+interval '30 minutes')`);
    assert.equal(idOf(await f.start(f.a)), s);
    assert.doesNotMatch(JSON.stringify((await f.read(f.b, s)).body), /10\.123456/);
    assert.equal((await f.publish(f.a, s)).status, 200);
    assert.match(JSON.stringify((await f.read(f.b, s)).body), /10\.123456/);
    // The other order: they leave while their position is being stored, and come back at once.
    const [again] = await during(/INSERT INTO public\."locate_friends_positions"/, () => f.publish(f.a, s), async () => { await f.leave(f.a, s); await f.start(f.a); });
    assert.equal(again.status, 403);
    assert.doesNotMatch(JSON.stringify((await f.read(f.b, s)).body), /10\.123456/);
  });

  it("a position that hangs before the server looks at it is not shown after leaving and coming back", async () => {
    const f = friends(), s = idOf(await f.start(f.a)), stored = () => count(`locate_friends_positions WHERE session_id='${s}' AND user_id='${f.a}'`);
    await f.start(f.b);
    for (const back of [true, false]) {
      const [late] = await during(/./, () => f.publish(f.a, s), async () => {
        await new Promise((ok) => setTimeout(ok, 5));
        assert.equal((await f.leave(f.a, s)).status, 200);
        if (back) assert.equal(idOf(await f.start(f.a)), s);
      });
      assert.deepEqual([late.status, stored()], [403, 0], back ? "it is from before they came back" : "they are gone");
      assert.doesNotMatch(JSON.stringify((await f.read(f.b, s)).body), /10\.123456/);
      if (back) assert.equal((await f.publish(f.a, s)).status, 200, "one that is sent now is stored");
    }
  });

  it("a position is taken away when somebody leaves, and an old one is neither shown nor kept when they come back", async () => {
    const f = friends(), s = idOf(await f.start(f.a)), stored = () => count(`locate_friends_positions WHERE session_id='${s}' AND user_id='${f.a}'`);
    const old = () => exec(`INSERT INTO locate_friends_positions(session_id,user_id,lat,lng,precision,rung,observed_at,written_at,expires_at) VALUES('${s}','${f.a}',10.123456,20.654321,'precise','network_location',now()-interval '1 minute',now()-interval '1 minute',now()+interval '30 minutes')`);
    await f.start(f.b);
    // The position is stored whole before the membership is closed: it goes with it.
    const [left, late] = await during(/UPDATE public\."locate_friends_members"/, () => f.leave(f.a, s), () => f.publish(f.a, s));
    assert.deepEqual([left.status, late.status, stored()], [200, 200, 0]);
    old();
    assert.equal(idOf(await f.start(f.a)), s);
    assert.equal(stored(), 0, "it is gone when they come back");
    // The database does not take it away: it is not shown all the same.
    await f.leave(f.a, s);
    old();
    await refusing(/DELETE FROM public\."locate_friends_positions"/, 1, () => f.start(f.a));
    assert.equal(stored(), 1);
    assert.doesNotMatch(JSON.stringify((await f.read(f.b, s)).body), /10\.123456/);
  });

  // ── Blocks, follows and friends ────────────────────────────────────────────

  const follow = (a: string, b: string) => call(a, "POST", `/users/${b}/follow`), block = (a: string, b: string) => call(a, "POST", `/users/${b}/block`), unblock = (a: string, b: string) => call(a, "DELETE", `/users/${b}/block`);
  const follows = (a: string, b: string) => count(`user_follows WHERE (follower_id,following_id) IN (('${a}','${b}'),('${b}','${a}'))`);

  it("a follow that is under way does not survive a block, and does not come back when it is lifted", async () => {
    for (const way of ["the follower", "the other one"]) {
      const [a, b] = [person("followera"), person("followerb")] as [string, string];
      const [late, blocked] = await during(/INSERT INTO public\."user_follows"/, () => follow(a, b), () => (way === "the follower" ? block(a, b) : block(b, a)));
      await settled();
      assert.deepEqual([late.status, blocked.status, follows(a, b)], [403, blocked.status, 0]);
      assert.ok(blocked.status < 300);
      const plain = await follow(a, b);
      assert.deepEqual(late.body, plain.body, "it says no more than a follow across a block says");
      assert.equal(notices(b), 0);
      assert.ok((await (way === "the follower" ? unblock(a, b) : unblock(b, a))).status < 300);
      assert.equal(follows(a, b), 0);
    }
  });

  it("a second tap whose look at the blocks fails leaves the follow that the first one stored", async () => {
    const [a, b, c] = [person("tapa"), person("tapb"), person("tapc")] as [string, string, string], unreadable = () => { refusal = { at: /FROM public\."blocks"/, left: 99 }; };
    try {
      const [second, first] = await during(/INSERT INTO public\."user_follows"/, () => follow(a, b), async () => { const r = await follow(a, b); await settled(); unreadable(); return r; });
      assert.deepEqual([first.status, second.status, follows(a, b), notices(b)], [201, 503, 1, 1]);
      // One that this very request stored is taken back: nobody could say whether a block came in between.
      refusal = null;
      const [own] = await during(/INSERT INTO public\."user_follows"/, () => follow(a, c), async () => unreadable());
      assert.deepEqual([own.status, follows(a, c), notices(c)], [503, 0, 0]);
    } finally { refusal = null; }
  });

  it("a follow that is left over from before goes when the block is lifted", async () => {
    const [a, b] = [person("leftovera"), person("leftoverb")] as [string, string];
    assert.ok((await block(b, a)).status < 300);
    exec(`SET session_replication_role=replica; INSERT INTO user_follows(follower_id,following_id) VALUES('${a}','${b}')`);
    assert.ok((await unblock(b, a)).status < 300);
    assert.equal(follows(a, b), 0);
  });

  it("the same block again gets the same answer and finishes what the first one left", async () => {
    const [a, b] = [person("blockera"), person("blockerb")] as [string, string];
    await follow(b, a);
    const first = await refusing(/DELETE FROM public\."user_follows"/, 9, () => block(a, b));
    assert.equal(count(`blocks WHERE blocker_id='${a}' AND blocked_id='${b}'`), 1);
    assert.equal(follows(a, b), 1);
    exec(`SET session_replication_role=replica; UPDATE blocks SET created_at=now()-interval '10 days' WHERE blocker_id='${a}'; UPDATE user_interaction_cooldowns SET expires_at=now()+interval '80 days' WHERE '${a}' IN (user_id,target_user_id) AND '${b}' IN (user_id,target_user_id)`);
    const until = () => scalar(`SELECT string_agg(date_trunc('day',expires_at)::text,',' ORDER BY user_id) FROM user_interaction_cooldowns WHERE '${a}' IN (user_id,target_user_id) AND '${b}' IN (user_id,target_user_id)`);
    const before = until();
    assert.equal(count(`user_interaction_cooldowns WHERE '${a}' IN (user_id,target_user_id) AND expires_at>now()+interval '81 days'`), 0, "the pause that is there is shorter than a new one");
    assert.ok(first.status < 300 || first.status >= 500, JSON.stringify(first));
    await twice(() => block(a, b), [b]);
    assert.deepEqual([follows(a, b), count(`blocks WHERE blocker_id='${a}'`), until()], [0, 1, before], "one block, and its waiting time is not made longer");
    // Whoever is blocked learns nothing from trying.
    assert.ok((await block(b, a)).status !== 599);
  });

  /** A friend request that is asked, and the two doors to answer it. */
  async function asked() {
    const [x, y] = [person("askera"), person("askerb")] as [string, string], id = (await call(x, "POST", `/users/${y}/friend-request`)).body.requestId as string;
    assert.ok(id);
    return { x, y, id, answer: (door: string, what: string, who = what === "cancel" ? x : y) => call(who, "POST", door === "profile" ? `/friend-requests/${id}/${what}` : `/me/requests/friend_request/${id}/${what}`),
      stored: () => scalar(`SELECT status FROM friend_requests WHERE id='${id}'`), friends: () => count(`user_friendships WHERE '${x}' IN (user_a,user_b) AND '${y}' IN (user_a,user_b)`) };
  }
  for (const door of ["profile", "inbox"]) it(`${door}: the same answer to a friend request again is the same answer, and only for the person whose answer it is`, async () => {
    for (const [what, status, friendships] of [["accept", "accepted", 1], ["decline", "declined", 0], ["cancel", "cancelled", 0]] as const) {
      const r = await asked();
      await twice(() => r.answer(door, what), [r.x, r.y]);
      assert.deepEqual([r.stored(), r.friends()], [status, friendships]);
      assert.equal((await r.answer(door, what, person("stranger"))).status >= 400, true);
      assert.ok((await r.answer(door, what === "accept" ? "decline" : "accept")).status >= 400, "another answer than the one that stands is still refused");
      assert.equal(r.stored(), status);
      if (what !== "accept") continue;
      await twice(() => call(r.x, "DELETE", `/me/friends/${r.y}`));
      assert.equal(r.friends(), 0);
      assert.ok((await r.answer(door, "accept")).status >= 400, "the friendship has ended: an old answer does not say that they are friends");
      assert.equal(r.friends(), 0);
    }
  });

  for (const door of ["profile", "inbox"]) it(`${door}: the same answer to a friend request twice at once is one answer, wherever the two meet`, async () => {
    for (const [what, status, friendships] of [["accept", "accepted", 1], ["decline", "declined", 0], ["cancel", "cancelled", 0]] as const) {
      for (const at of [/friend_request_decide/, /public\."user_privacy_settings"/]) {
        const r = await asked(); await settled();
        const told = notices(r.x), [one, two] = await during(at, () => r.answer(door, what), () => r.answer(door, what)); await settled();
        assert.deepEqual([one.status, one.body], [200, two.body], `${what} ${at}`);
        assert.equal(two.status, 200);
        assert.deepEqual([r.stored(), r.friends(), notices(r.x) - told], [status, friendships, friendships], what);
      }
      // Another answer than the one that came first is refused as before.
      const r = await asked(), other = what === "accept" ? "decline" : "accept";
      const [late, first] = await during(/public\."user_privacy_settings"/, () => r.answer(door, other), () => r.answer(door, what));
      assert.deepEqual([late.status >= 400, first.status, r.stored(), r.friends()], [true, 200, status, friendships]);
    }
    // An accept whose friendship is gone, although the request still says accepted, does not say that they are friends.
    const r = await asked();
    await r.answer(door, "accept");
    exec(`SET session_replication_role=replica; DELETE FROM user_friendships WHERE '${r.x}' IN (user_a,user_b)`);
    assert.deepEqual([r.stored(), (await r.answer(door, "accept")).status], ["accepted", 400]);
  });

  it("removing somebody from a circle again is the same answer, and two invitations at once are one", async () => {
    const [p, q] = [person("invitera"), person("inviterb")] as [string, string], invite = () => call(p, "POST", "/circle-invites", { recipientId: q });
    const [slow, quick] = await during(/INSERT INTO public\."circle_invites"/, invite, invite);
    await settled();
    assert.ok(slow.status < 300 && quick.status < 300, JSON.stringify([slow, quick]));
    assert.deepEqual([slow.body.inviteId, slow.body.status, count(`circle_invites WHERE owner_id='${p}'`)], [quick.body.inviteId, "pending", 1]);
    assert.equal(notices(q), 1);
    assert.ok((await call(q, "POST", `/circle-invites/${quick.body.inviteId}/accept`)).status < 300);
    await twice(() => call(p, "DELETE", `/circles/${p}/members/${q}`));
    assert.equal((await call(p, "DELETE", `/circles/${p}/members/${person("stranger")}`)).status, 404);
  });

  // ── Saved location ─────────────────────────────────────────────────────────

  function located() {
    const u = person("located"), send = (body: Row) => call(u, "POST", "/me/location-state", body), at = (ms: number) => new Date(Date.now() - ms).toISOString();
    return { u, off: () => send({ source: "none", permissionStatus: "denied", coords: null }), at, send,
      fix: (more: Row = {}) => send({ source: "gps", permissionStatus: "granted", coords: { lat: 10.12345, lng: 20.54321, accuracyMeters: 5, ...more }, place: { city: "Rome", country: "Italy" } }),
      row: () => one(`SELECT lat IS NULL AS without,permission_status,source FROM user_location_state WHERE user_id='${u}'`) };
  }
  it("a position that was on its way when location was switched off is not stored and does not switch it on", async () => {
    for (const more of [(l: ReturnType<typeof located>) => ({ observedAt: l.at(3000) }), () => ({})]) {
      const l = located();
      assert.equal((await l.fix({ observedAt: l.at(60_000) })).status, 200);
      const [late, off] = await during(/(UPDATE|INSERT INTO) public\."user_location_state"/, () => l.fix(more(l)), l.off);
      await settled();
      assert.deepEqual([late.status, off.status], [200, 200]);
      assert.deepEqual(l.row(), { without: true, permission_status: "denied", source: "none" });
      assert.equal((await l.fix({ observedAt: l.at(0) })).status, 200);
      assert.deepEqual(l.row(), { without: false, permission_status: "granted", source: "gps" }, "switched on again, it is stored");
    }
  });
  it("a request that hangs before it is looked at does not undo what was decided meanwhile", async () => {
    for (const more of [{}, { askedAgoMs: 200 }]) {
      const l = located();
      await l.fix({ observedAt: l.at(60_000) });
      const [late, off] = await during(/./, () => l.fix({ observedAt: l.at(0), ...more }), async () => { await new Promise((ok) => setTimeout(ok, 5)); return l.off(); });
      assert.deepEqual([late.status, late.body.observation, off.status], [200, "withdrawn_ignored", 200]);
      assert.deepEqual(l.row(), { without: true, permission_status: "denied", source: "none" });
    }
    // The same for a city that is picked on another phone: a position that was asked for before it does not replace it.
    const l = located(), city = () => scalar(`SELECT coalesce(manual_city,'none') FROM user_location_state WHERE user_id='${l.u}'`);
    await l.fix({ observedAt: l.at(60_000) });
    const [late] = await during(/./, () => l.fix({ observedAt: l.at(0), askedAgoMs: 0 }), async () => { await new Promise((ok) => setTimeout(ok, 5)); return l.send({ source: "manual", manualCity: "Paris", manualCountry: "France" }); });
    assert.deepEqual([late.body.observation, late.body.manualCityKept, city()], ["written", true, "Paris"]);
  });
  it("of a position that came too late, the city that was picked with it still counts", async () => {
    const l = located();
    await l.fix({ observedAt: l.at(60_000) });
    const [late] = await during(/UPDATE public\."user_location_state"/, () => l.send({ source: "gps", permissionStatus: "granted", coords: { lat: 1.5, lng: 2.5, observedAt: l.at(0) }, manualCity: "Paris", manualCountry: "France" }), l.off);
    assert.deepEqual([late.body.observation, one(`SELECT lat,permission_status,manual_city FROM user_location_state WHERE user_id='${l.u}'`)], ["withdrawn_ignored", { lat: null, permission_status: "denied", manual_city: "Paris" }]);
  });
  it("the first position of all and one that was asked before location was switched off", async () => {
    const l = located();
    assert.equal((await l.fix({ observedAt: l.at(1000) })).status, 200);
    assert.equal(l.row().permission_status, "granted");
    await l.off();
    exec(`UPDATE user_location_state SET updated_at=now()-interval '1 second' WHERE user_id='${l.u}'`);
    const old = await l.send({ source: "gps", permissionStatus: "granted", coords: { lat: 1.5, lng: 2.5, observedAt: l.at(0), askedAgoMs: 60_000 } });
    assert.equal(old.status, 200);
    assert.deepEqual(l.row(), { without: true, permission_status: "denied", source: "none" });
  });

  // ── Trust ──────────────────────────────────────────────────────────────────

  function finding(severity = "serious") {
    const who = person("reported"), id = randomUUID();
    exec(`INSERT INTO trust_events(id,user_id,event_type,category,delta,severity,source_type,status) VALUES('${id}','${who}','behavior_report_confirmed','respect_safety',-10,'${severity}','moderation','pending_review')`);
    return { who, id, confirm: () => call(admin, "POST", `/admin/trust/events/${id}/confirm`, { reason: "Reviewed" }), restore: () => revokeModerationTrustConsequences(bridge.client as any, admin, who, "Restored"),
      caps: () => count(`trust_caps WHERE user_id='${who}' AND lifted_at IS NULL`), status: () => scalar(`SELECT status FROM trust_events WHERE id='${id}'`),
      probation: () => scalar(`SELECT coalesce((SELECT on_probation FROM trust_profiles WHERE user_id='${who}'),false)`),
      confirmed: () => count(`trust_admin_actions WHERE target_user='${who}' AND action_type='confirm_event'`) };
  }
  it("a report confirmed while the account is restored leaves no limit and no probation, whichever comes first", async () => {
    for (const [at, told] of [[/INSERT INTO public\."trust_caps"/, false], [/FROM public\."trust_settings"/, true]] as const) {
      const f = finding("severe");
      const [late, restored] = await during(at, f.confirm, f.restore);
      await settled();
      assert.equal(restored.incomplete, false);
      assert.equal(late.status, told ? 200 : 400, "only a confirmation that was complete before is told as one");
      assert.deepEqual([f.status(), f.caps(), f.probation(), f.confirmed()], ["dismissed", 0, "f", told ? 1 : 0]);
    }
    const g = finding();
    const [, confirmed] = await during(/UPDATE public\."trust_events"/, g.restore, g.confirm);
    await settled();
    assert.equal(confirmed.status, 200, "it was confirmed before the account was restored");
    assert.deepEqual([g.status(), g.caps()], ["dismissed", 0]);
  });
  it("taking back a confirmation leaves a probation that something else set", async () => {
    const f = finding("severe");
    // Between what the confirmation writes and its second look, the account is restored and put on probation for another reason.
    const [late] = await during(/^SELECT(?!.*"user_id").*FROM public\."trust_events"/s, f.confirm, async () =>
      exec(`UPDATE trust_events SET status='dismissed' WHERE id='${f.id}'; UPDATE trust_profiles SET on_probation=true,probation_ends_at='2099-01-01' WHERE user_id='${f.who}'`));
    assert.deepEqual([late.status, f.caps(), f.probation(), scalar(`SELECT probation_ends_at='2099-01-01' FROM trust_profiles WHERE user_id='${f.who}'`)], [400, 0, "t", "t"]);
  });
  it("restoring again frees an account whose limit was left from before", async () => {
    const f = finding();
    assert.equal((await f.confirm()).status, 200);
    assert.equal(f.caps() > 0, true);
    exec(`UPDATE trust_events SET status='dismissed' WHERE id='${f.id}'`);
    const other = randomUUID();
    exec(`INSERT INTO trust_caps(id,user_id,category,ceiling_score,reason_code) VALUES('${other}','${f.who}','respect_safety',50,'admin_override')`);
    const r = await f.restore();
    assert.deepEqual([r.incomplete, r.eventsDismissed, r.capsLifted > 0], [false, 0, true]);
    assert.deepEqual([f.caps(), count(`trust_caps WHERE id='${other}' AND lifted_at IS NULL`)], [1, 1], "a limit an administrator set by hand stays");
  });

  it("a gaming flag that was reviewed comes back only on newer evidence", async () => {
    const [a, b] = [person("ringa"), person("ringb")] as [string, string];
    const meet = (x: string, y: string) => exec(`INSERT INTO trust_events(user_id,event_type,category,delta,severity,source_type,source_id,status,metadata) VALUES('${x}','plan_attended','plan_attendance',2,'minor','plan',gen_random_uuid(),'applied','{"${COUNTERPARTY_METADATA_KEY}":"${y}"}')`);
    const flags = (more = "") => rows(`SELECT id FROM trust_reviews WHERE user_id IN ('${a}','${b}') AND review_type='gaming_suspected' ${more}`).map((r) => r.id as string);
    meet(a, b); meet(b, a);
    // What was reviewed about each of them and somebody else says nothing about these two.
    for (const u of [a, b]) exec(`INSERT INTO trust_reviews(user_id,review_type,status,resolved_at,metadata) VALUES('${u}','gaming_suspected','resolved',now()+interval '1 minute','{"pattern":"mutual_ring","withUserId":"${person("ringother")}"}')`);
    await runGamingDetectionScan(bridge.client as any);
    const first = flags("AND status='open'");
    assert.equal(first.length > 0, true);
    exec(`DELETE FROM trust_reviews WHERE user_id IN ('${a}','${b}') AND status='resolved'`);
    for (const id of first) assert.equal((await call(admin, "POST", `/admin/trust/gaming-flags/${id}/mark-reviewed`, { notes: "Two friends" })).status, 200);
    await runGamingDetectionScan(bridge.client as any);
    assert.deepEqual(flags().length, first.length, "nothing new happened");
    meet(a, b);
    await runGamingDetectionScan(bridge.client as any);
    assert.equal(flags().length, first.length * 2);
    await runGamingDetectionScan(bridge.client as any);
    assert.equal(flags().length, first.length * 2);
  });

  it("the same restriction twice is one, and lifting it lifts it", async () => {
    const who = person("restricted"), restrict = (reason = "Spam") => call(admin, "POST", `/admin/trust/users/${who}/restrict`, { restrictionType: "messaging", reason, expiresAt: null });
    const lift = (id: string) => call(admin, "POST", `/admin/trust/restrictions/${id}/remove`, { reason: "Resolved", targetUser: who });
    const active = () => count(`trust_restrictions WHERE user_id='${who}' AND lifted_at IS NULL`), logged = () => count(`trust_admin_actions WHERE target_user='${who}' AND action_type='apply_restriction'`);
    const first = await twice(() => restrict());
    assert.deepEqual([active(), logged()], [1, 1]);
    const other = await restrict("Threats");
    assert.equal(active(), 2, "another reason is another restriction");
    const lifted = await lift(first.body.restrictionId);
    assert.deepEqual([lifted.status, lifted.body.stillRestricted], [200, true], "the administrator hears that another one is still there");
    const all = await lift(other.body.restrictionId);
    assert.deepEqual([all.status, all.body.stillRestricted, active()], [200, false, 0]);
    if (migrated) {
      const [slow, quick] = await during(/INSERT INTO public\."trust_restrictions"/, restrict, restrict);
      assert.deepEqual([slow.status, slow.body.restrictionId, active()], [quick.status, quick.body.restrictionId, 1]);
    } else assert.equal((await restrict()).status, first.status);
  });

  it("an account with several restrictions of one kind can be deleted", async () => {
    const db = { client: bridge.client, query: (sql: string) => engine.query(sql), exec: async (sql: string) => exec(sql), seedUser: async (label: string) => ({ id: person(label) }) } as unknown as Parameters<typeof interruptionHarness>[0];
    const h = interruptionHarness(db, admin), s = await h.requested();
    for (const reason of ["Spam", "Threats", "Scam"]) assert.equal((await call(admin, "POST", `/admin/trust/users/${s.user}/restrict`, { restrictionType: "messaging", reason, expiresAt: null })).status, 201);
    const ids = rows<Row>(`SELECT id FROM trust_restrictions WHERE user_id='${s.user}'`).map((r) => `'${r.id}'`).join(",");
    // A meeting point, a session and a follow of theirs, and what the owner decided for these tables.
    const friend = person("staysbehind"), t = trip(friend, s.user);
    exec(`INSERT INTO user_follows(follower_id,following_id) VALUES('${s.user}','${friend}'),('${friend}','${s.user}');
      INSERT INTO circle_meeting_points(context_type,context_id,host_user_id,venue_label,is_active) VALUES('trip','${t}','${s.user}','Gate 1',true),('trip','${t}','${s.user}','Gate 2',false)`);
    assert.ok((await call(s.user, "POST", "/locate-friends/sessions", { groupScopeKind: "trip", groupScopeId: t, ttlMinutes: 60, ceiling: "precise" })).status < 300);
    const restore = _setRulingsForTest({ ...rulingsToday(), approvals: APPROVALS.filter(({ group }) => ["trust", "gatherings", "whereabouts"].includes(group)) });
    try {
      const outcome = await executeAccountDeletion(h.worker(s.user).client, s.user, s.opts);
      assert.deepEqual([outcome.ok, outcome.steps.filter((step) => !step.ok)], [true, []]);
    } finally { restore(); }
    assert.deepEqual([follows(s.user, friend), count(`circle_meeting_points WHERE host_user_id='${s.user}'`), count(`locate_friends_sessions WHERE created_by='${s.user}'`)], [0, 0, 0]);
    assert.equal(await h.authPresent(s.user), false);
    assert.deepEqual(rows(`SELECT count(*)::int AS n,count(DISTINCT user_id)::int AS numbers,bool_or(user_id='${s.user}') AS named,count(reason)::int AS reasons,count(lifted_at)::int AS lifted FROM trust_restrictions WHERE id IN (${ids})`),
      [{ n: 3, numbers: 1, named: false, reasons: 0, lifted: 0 }]);
  });
}

for (const [name, copy, migrated] of [["without 4479", "circle_trust_without", false], ["with 4479", "circle_trust_with", true]] as const) {
  describe(`circles, follows and trust, decided once: ${name}`, { skip }, () => {
    enableSyntheticDeletion();
    before(() => open(copy, migrated));
    after(() => close(copy));
    beforeEach(() => _resetRateLimit());
    cases(migrated);
  });
}

// ── The file itself ──────────────────────────────────────────────────────────

describe("migration 4479", { skip }, () => {
  const COPY = "circle_trust_migration", server479 = "server that runs meanwhile";
  const refused = (sql: string, words: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0, "it was expected to refuse"); assert.match(r.stderr, words); };
  const structure = () => JSON.stringify(rows(`SELECT p.oid::regprocedure::text AS name,md5(pg_get_functiondef(p.oid)) AS body,coalesce(p.proacl::text,'') AS acl FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('follow_pair_not_blocked','locate_session_alone','circle_meeting_point_decide')
    UNION ALL SELECT indexname,indexdef,'' FROM pg_indexes WHERE tablename IN ('user_follows','locate_friends_sessions','circle_meeting_points','trust_restrictions')
    UNION ALL SELECT tgname::text,pg_get_triggerdef(oid),'' FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.user_follows'::regclass,'public.locate_friends_sessions'::regclass,'public.circle_meeting_points'::regclass,'public.trust_restrictions'::regclass) ORDER BY 1`));
  const kept = () => JSON.stringify(rows(`SELECT 'follow' AS kind,follower_id::text AS a,following_id::text AS b,'' AS c FROM user_follows UNION ALL SELECT 'session',id::text,started_at::text,coalesce(ended_at::text,'') FROM locate_friends_sessions
    UNION ALL SELECT 'point',id::text,venue_label,is_active::text FROM circle_meeting_points UNION ALL SELECT 'restriction',id::text,reason,(lifted_at IS NULL)::text FROM trust_restrictions UNION ALL SELECT 'presence',user_id::text,context_id::text,coalesce(expires_at::text,'') FROM circle_presence ORDER BY 1,2,3`));
  let earlier = "", a = "", b = "", c = "", t = "", endless = "", going = "", after479 = "";
  const id = Object.fromEntries(["p1", "p2", "p3", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "s1", "s2"].map((k) => [k, randomUUID()])) as Record<string, string>;
  /** Two sessions: `first` is stored while `second` waits for it. */
  async function waiting(first: string, second: string): Promise<string> {
    const [x, y] = [new pg.Client(urlOf(COPY)), new pg.Client(urlOf(COPY))];
    await Promise.all([x.connect(), y.connect()]);
    try {
      const pid = (await y.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await x.query("BEGIN"); await x.query(first);
      let early: string | null = null;
      const answer = y.query(second).then((r) => JSON.stringify(r.rows[0] ?? {}), (e) => String(e.code));
      void answer.then((got) => { early = got; });
      while ((await x.query("SELECT cardinality(pg_blocking_pids($1)) AS n", [pid])).rows[0].n === 0) assert.equal(early, null, "it did not wait for the other session");
      await x.query("COMMIT");
      return await answer;
    } finally { await x.end(); await y.end(); }
  }

  before(() => {
    copyOf(COPY);
    if (installed()) run(rollback());
    [a, b, c] = [seedUser("rowsa"), seedUser("rowsb"), seedUser("rowsc")] as [string, string, string];
    t = trip(a, b); endless = trip(a, c); const now = trip(a, c); going = now;
    exec(`UPDATE trips SET start_date='2026-03-01',end_date='2026-03-09' WHERE id='${t}'; UPDATE trips SET start_date=NULL,end_date=NULL WHERE id='${endless}';
      INSERT INTO user_follows(follower_id,following_id) VALUES('${a}','${b}'),('${b}','${a}'),('${a}','${c}');
      INSERT INTO circle_meeting_points(id,context_type,context_id,host_user_id,venue_label,is_active,created_at) VALUES('${id.p1}','trip','${t}','${a}','Old',true,'2026-03-01'),('${id.p2}','trip','${t}','${a}','New',true,'2026-03-02'),('${id.p3}','trip','${endless}','${a}','Off',false,'2026-03-02');
      INSERT INTO trust_restrictions(id,user_id,restriction_type,reason,created_at,expires_at) VALUES('${id.r1}','${a}','messaging','Spam','2026-03-01',NULL),('${id.r2}','${a}','messaging','Spam','2026-03-02',NULL),('${id.r3}','${a}','messaging','Spam','2026-03-01','2099-01-01'),('${id.r4}','${a}','messaging','Threats','2026-03-01',NULL);
      INSERT INTO trust_restrictions(id,user_id,restriction_type,reason,created_at,lifted_at) VALUES('${id.r5}','${a}','messaging','Spam','2026-02-01','2026-02-02');
      INSERT INTO trust_restrictions(id,user_id,restriction_type,reason,created_at) VALUES('${id.r6}','${id.p1}','messaging',NULL,'2026-03-01'),('${id.r7}','${id.p1}','messaging',NULL,'2026-03-02');
      INSERT INTO locate_friends_sessions(id,group_scope_kind,group_scope_id,created_by,started_at,expires_at,ceiling) VALUES('${id.s1}','trip','${t}','${a}',now(),now()+interval '1 hour','precise'),('${id.s2}','trip','${t}','${b}',now(),now()+interval '1 hour','precise');
      INSERT INTO circle_presence(user_id,context_type,context_id,status,updated_at) VALUES('${a}','trip','${t}','arrived','2026-03-05'),('${c}','trip','${endless}','arrived','2026-03-05');
      INSERT INTO circle_presence(user_id,context_type,context_id,status,updated_at,expires_at) VALUES('${b}','trip','${t}','arrived','2026-03-05','2026-03-06');
      INSERT INTO circle_presence(user_id,context_type,context_id,status,needs_help) VALUES('${c}','trip','${t}','needs_help',true),('${c}','trip','${now}','needs_help',true);
      INSERT INTO blocks(blocker_id,blocked_id) VALUES('${b}','${a}')`);
    assert.equal(count("user_follows"), 3, "the earlier structure keeps a follow across a block");
    earlier = structure();
  });
  after(() => drop(COPY));

  it("ends what may not be there and leaves every other row", () => {
    assert.match(run(migration()), /4479: 2 follow\(s\) across a block ended; 1 second meeting point\(s\) switched off; 1 repeated restriction\(s\) merged; 2 presence row\(s\) given an end/);
    assert.deepEqual(rows("SELECT follower_id,following_id FROM user_follows"), [{ follower_id: a, following_id: c }]);
    assert.deepEqual(rows("SELECT id FROM circle_meeting_points WHERE is_active"), [{ id: id.p2 }]);
    assert.deepEqual(rows<Row>("SELECT id FROM trust_restrictions WHERE lifted_at IS NULL").map((r) => r.id).sort(), [id.r1, id.r3, id.r4, id.r6, id.r7].sort(), "two of a deleted account say nothing any more, and stay as they are");
    assert.equal(scalar(`SELECT lifted_at='2026-02-02' FROM trust_restrictions WHERE id='${id.r5}'`), "t");
    assert.equal(count("locate_friends_sessions WHERE ended_at IS NULL"), 2);
    assert.equal(count(`circle_presence WHERE (user_id='${a}' AND expires_at='2026-03-10 23:59:59+00') OR (user_id='${b}' AND expires_at='2026-03-06') OR (user_id='${c}' AND context_id='${endless}' AND expires_at IS NULL)`), 3);
    assert.deepEqual(rows(`SELECT context_id,expires_at>now() AS later FROM circle_presence WHERE status='needs_help' ORDER BY expires_at`), [{ context_id: going, later: true }, { context_id: t, later: null }], "a call for help of a trip that is over does not disappear");
  });
  it("a second run changes nothing", () => {
    const now = structure(), stored = kept();
    run(migration());
    assert.deepEqual([structure(), kept()], [now, stored]);
    after479 = now;
  });
  it("only the server decides, and nobody calls what the triggers call", () => {
    const F = "public.circle_meeting_point_decide(text,text,uuid,uuid,timestamptz,jsonb)";
    for (const [role, f, may] of [["anon", F, "f"], ["authenticated", F, "f"], ["service_role", F, "t"], ["authenticated", "public.follow_pair_not_blocked()", "f"], ["authenticated", "public.locate_session_alone()", "f"]] as const) assert.equal(scalar(`SELECT has_function_privilege('${role}','${f}','EXECUTE')`), may, `${role} ${f}`);
  });
  it("what the server before it writes still works, one at a time", () => {
    exec(`UPDATE circle_meeting_points SET is_active=false WHERE context_id='${t}' AND is_active; INSERT INTO circle_meeting_points(context_type,context_id,host_user_id,venue_label,is_active) VALUES('trip','${t}','${a}','${server479}',true)`);
    refused(`INSERT INTO circle_meeting_points(context_type,context_id,host_user_id,venue_label,is_active) VALUES('trip','${t}','${a}','Second',true)`, /circle_meeting_points_one_active/);
    refused(`INSERT INTO trust_restrictions(user_id,restriction_type,reason) VALUES('${a}','messaging','Spam')`, /trust_restrictions_one_active/);
    exec(`INSERT INTO trust_restrictions(user_id,restriction_type,reason) VALUES('${b}','messaging','Spam'); INSERT INTO user_follows(follower_id,following_id) VALUES('${c}','${a}')`);
    refused(`INSERT INTO user_follows(follower_id,following_id) VALUES('${a}','${b}')`, /this follow is not possible/);
  });
  it("a follow, a session and a meeting point wait for the other one and see it", async () => {
    const [x, y] = [seedUser("waitx"), seedUser("waity")] as [string, string], w = trip(x, y);
    assert.equal(await waiting(`INSERT INTO blocks(blocker_id,blocked_id) VALUES('${y}','${x}')`, `INSERT INTO user_follows(follower_id,following_id) VALUES('${x}','${y}')`), "23514");
    const start = (who: string) => `INSERT INTO locate_friends_sessions(group_scope_kind,group_scope_id,created_by,started_at,expires_at,ceiling) VALUES('trip','${w}','${who}',now(),now()+interval '1 hour','precise')`;
    assert.equal(await waiting(start(x), start(y)), "23505");
    const set = (venue: string, asked: string) => `SELECT public.circle_meeting_point_decide('set','trip','${w}','${x}','${asked}','{"venue_label":"${venue}"}')->>'outcome' AS outcome`;
    assert.deepEqual(JSON.parse(await waiting(set("Gate 2", "2026-04-01T10:00:02Z"), set("Gate 1", "2026-04-01T10:00:01Z"))), { outcome: "overtaken" });
    assert.deepEqual(JSON.parse(await waiting(set("Gate 3", "2026-04-01T10:00:03Z"), set("Gate 3", "2026-04-01T10:00:03Z"))), { outcome: "same" });
    assert.deepEqual(rows(`SELECT venue_label FROM circle_meeting_points WHERE context_id='${w}' AND is_active`), [{ venue_label: "Gate 3" }]);
  });
  it("it does not replace what it does not know", () => {
    run(rollback());
    exec("CREATE FUNCTION public.locate_session_alone() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'");
    refused(migration(), /locate_session_alone is not a text this file knows/);
    refused(rollback(), /it is not installed/);
    exec("DROP FUNCTION public.locate_session_alone(); CREATE INDEX trust_restrictions_one_active ON trust_restrictions(user_id)");
    refused(migration(), /another index has the name trust_restrictions_one_active/);
    exec("DROP INDEX trust_restrictions_one_active; ALTER TABLE blocks DISABLE TRIGGER friend_pair_blocked");
    refused(migration(), /4469 has to be installed first/);
    exec("ALTER TABLE blocks ENABLE TRIGGER friend_pair_blocked");
    assert.equal(structure(), earlier, "the way back leaves the structure from before");
  });
  it("applied again after the way back, it is what it was, and the rows are still there", () => {
    const stored = kept();
    run(migration());
    assert.deepEqual([structure(), kept()], [after479, stored]);
    exec("CREATE OR REPLACE FUNCTION public.locate_session_alone() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'");
    refused(rollback(), /a function is not the text of 4479/);
  });
});

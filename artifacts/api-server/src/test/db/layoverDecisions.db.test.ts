/**
 * A layover keeps what its traveller decided last: the times, the plan, the trip row, sharing, the way back and the Safe
 * Return timer. Over HTTP through the real routes and PostgreSQL, on three structures:
 *
 *   without 4477         a copy of the database this suite is given, with 4477 and 4490 taken out where they are installed
 *   with 4477            every check, also those that only the database can hold
 *   with 4477 and 4490   what a reported flight changes: its times, the report, the timer. The delay is counted from the
 *                        original departure here only: before 4490 the departure and its report are stored one by one
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after everything
 * it has read. `together` lets several requests stand inside the database at the same moment, which is what the locks are
 * for. `refusing` lets the database refuse a named statement a number of times. Nothing waits for a clock. Real:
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
import { executeTripCommand } from "../../domain/trips/commands/tripKernel.js";
import { addFlightSegmentPayload } from "../../domain/trips/services/TripFlightSegments.js";
import { _setTestFetch } from "../../lib/push.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = "../../migrations/4477_layover_decisions.sql";
const ROLLBACK = "../../../../../db/rollback/2026-12-28-4477-layover-decisions-rollback.sql";
const MOVE = "../../migrations/4490_layover_departure_with_its_report.sql";
const MOVE_ROLLBACK = "../../../../../db/rollback/2026-12-29-4490-layover-departure-with-its-report-rollback.sql";
const moveInstalled = () => scalar("SELECT to_regprocedure('public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb)') IS NOT NULL") === "t";
const installed = () => scalar("SELECT to_regprocedure('public.layover_plan_stop_write(uuid,uuid,jsonb,integer)') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0, refusal: { at: RegExp; left: number; code: string } | null = null, crowd: { at: RegExp; arrive: () => Promise<void> } | null = null;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
    if (meeting && statements.some((s) => meeting!.at.test(s))) { const { go } = meeting; meeting = null; await go(); }
    if (crowd && statements.some((s) => crowd!.at.test(s))) await crowd.arrive();
    if (refusal && refusal.left > 0 && statements.some((s) => refusal!.at.test(s))) {
      refusal.left -= 1;
      throw Object.assign(new Error("refused by this test"), { code: refusal.code });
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
/**
 * All of them at once: each gets as far as the statement `at`, then `held` is locked, and it is let go when every one of them
 * waits for a lock in the database. So each has begun its statement before any of them has written.
 */
async function together<T>(at: RegExp, held: string, requests: Array<() => Promise<T>>): Promise<T[]> {
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    let here = 0, go!: () => void, stop!: (why: Error) => void;
    const everyone = new Promise<void>((ok, no) => { go = ok; stop = no; });
    crowd = { at, arrive: async () => { here += 1; if (here === requests.length) { crowd = null; await holder.query(held); go(); } await everyone; } };
    const answers = Promise.all(requests.map((send) => send()));
    answers.then((a) => stop(new Error(`not all of them sent ${at}: ${JSON.stringify(a)}`)), stop);
    await everyone;
    for (let looks = 0, waiting = 0; waiting < requests.length; looks += 1) {
      assert.ok(looks < 5_000, `${waiting} of ${requests.length} wait in the database`);
      waiting = Number((await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rows[0].n);
      await new Promise((ok) => setTimeout(ok, 1));
    }
    await holder.query("COMMIT");
    return await answers;
  } finally { crowd = null; await holder.query("ROLLBACK"); holder.release(); }
}
/**
 * `late` has read everything before `early` stores its new time, and overtakes it: `early` waits before its statement `at`
 * until `late` has its answer.
 */
async function overtaking(at: RegExp, early: () => Promise<Answer>, late: () => Promise<Answer>): Promise<[Answer, Answer]> {
  let first: Promise<Answer> | undefined, waits = false;
  meeting = { at: SESSION, go: () => new Promise<void>((ok) => {
    meeting = { at, go: async () => { waits = true; ok(); await second.catch(() => {}); } };
    first = early();
    first.finally(ok).catch(() => {});
  }) };
  const second = late(), answer = await second;
  meeting = null;
  assert.ok(first && waits, `the two never met: ${got(answer)}`);
  return [await first, answer];
}
/** The server's clock stands still meanwhile, so the layover keeps one snapshot. */
async function inOneMinute(what: () => Promise<void>): Promise<void> {
  const clock = Date.now, now = clock();
  Date.now = () => now;
  try { await what(); } finally { Date.now = clock; }
}
/** The server's clock moves on only when it is told to. */
async function onAClock(what: (later: (ms: number) => void) => Promise<void>): Promise<void> {
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  try { await what((ms) => { now += ms; }); } finally { Date.now = clock; }
}
/** The database refuses the statement `at` the next `times` times while `what` runs. */
async function refusing<T>(at: RegExp, times: number, what: () => Promise<T>, code = "57014"): Promise<T> {
  refusal = { at, left: times, code };
  try {
    const answer = await what();
    await settled();
    assert.equal(refusal.left < times, true, `nothing was sent that is ${at}: ${JSON.stringify(answer)}`);
    return answer;
  } finally { refusal = null; }
}
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean, withMove: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  airports = withMove ? ["KUL", "CDG"] : withMigration ? ["HKG", "AMS"] : ["SIN", "LHR"];
  if (!withMove && moveInstalled()) run(file(MOVE_ROLLBACK));
  if (withMigration !== installed()) run(file(withMigration ? MIGRATION : ROLLBACK));
  if (withMove && !moveInstalled()) run(file(MOVE));
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://layover-decisions.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  process.env["SESSION_SECRET"] ??= "layover-decisions-session-secret";
  _setTestClient(bridge.client, true);
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const name of ["airport", "layoverEvents", "layoverConstraints", "layoverConnections", "layoverJourney", "safeReturn", "trips"]) {
    app.use("/api", (await import(`../../routes/${name}.js`)).default);
  }
  app.use("/api", (await import("../../server/trips/flightSegmentRoute.js")).default);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.stack ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function close(copy: string): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestClient(null as any, false);
  _setTestFetch(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

const ON = {
  airport_mode_enabled: true, layover_plans_enabled: true, layover_safe_return_status_enabled: true, layover_flight_connections_enabled: true,
  trip_flight_segments_enabled: true, trip_kernel_enabled: true, layover_lifecycle_machine_enabled: true, telegraph_idempotent_send_enabled: true,
  safe_return_enabled: true, layover_safety_engine_enabled: true, layover_safe_return_product_enabled: true, layover_decision_persistence_enabled: true, passport_stamps_enabled: true,
  layover_stable_recommendation_ids_enabled: true, layover_experience_execution_enabled: true, layover_canonical_snapshot_enabled: true,
  layover_recommendation_snapshot_enabled: true, layover_recommendation_status_enabled: true,
};
function flags(wanted: Record<string, boolean>): void {
  exec(Object.entries(wanted).map(([flag, on]) => `INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on};`).join("\n"));
  invalidateFlagsCache();
}
const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  _resetRateLimit();
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const got = (a: Answer) => JSON.stringify(a.body);
const H = 3_600_000;
const T0 = Date.now();
/** That many hours from the start of this suite, on the second. */
const at = (hours: number) => new Date(Math.floor(T0 / 1000) * 1000 + hours * H).toISOString();
const same = (a: unknown, b: unknown, why = "") => assert.equal(new Date(String(a)).toISOString(), new Date(String(b)).toISOString(), why);

function trip(owner: string): string {
  const id = randomUUID();
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${id}','${owner}','Two weeks away','Singapore','planning');
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${id}','${owner}','owner','accepted') ON CONFLICT DO NOTHING`);
  return id;
}
/** Each copy its own airports: the server keeps the city it found for one. */
let airports = ["SIN", "LHR"];
const typed = (over: Row = {}) => ({ iata: airports[0], arrivalTime: at(-1), departureTime: at(9), flightType: "international", immigrationRequired: true, baggageMode: "CHECKED_THROUGH", recheckRequired: false, airportChangeRequired: false, ...over });
/** A layover as the app starts one, and what is done with it. */
async function layover(over: Row = {}, who = person("transit")) {
  const made = await call(who, "POST", "/airport/sessions", typed(over));
  assert.equal(made.status, 201, got(made));
  const id = made.body.session.id as string, path = `/airport/sessions/${id}`;
  const go = (method: string, rest: string, body?: unknown) => call(who, method, path + rest, body);
  return {
    who, id, go, tripId: (over["tripId"] ?? null) as string | null,
    edit: (body: Row) => go("PATCH", "", body),
    goBack: () => go("POST", "/return-now", {}),
    end: (outcome = "completed", more: Row = {}) => go("DELETE", "", { outcome, ...more }),
    report: (body: Row) => go("POST", "/disruption", body),
    left: () => go("POST", "/checkpoints", { type: "LANDSIDE_EXIT", operationId: randomUUID() }),
    arrived: () => go("POST", "/checkpoints", { type: "AIRPORT_REENTRY", operationId: randomUUID() }),
    stored: () => one(`SELECT * FROM layover_sessions WHERE id='${id}'`),
    stops: () => rows<Row>(`SELECT title,inside_airport,stop_order,recommendation_id FROM layover_plan_stops WHERE session_id='${id}' ORDER BY stop_order,created_at`),
    events: (type: string) => rows<Row>(`SELECT metadata FROM layover_events WHERE session_id='${id}' AND event_type='${type}' ORDER BY created_at`).map((r) => r["metadata"] as Row),
    planRows: (t: string) => rows<Row>(`SELECT status,starts_at,ends_at FROM trip_plan_items WHERE trip_id='${t}' AND source_type='layover_session' AND source_id='${id}' AND removed_at IS NULL`),
  };
}
type Layover = Awaited<ReturnType<typeof layover>>;
/** The write of a layover's row in the plan of its trip, through the trip kernel or directly. */
const PLAN_ROW = /public\."trip_kernel_execute"|(INSERT INTO|UPDATE) public\."trip_plan_items"/;
const SESSION = /UPDATE public\."layover_sessions"|public\."layover_disruption_move"/;
const STOP = /public\."layover_plan_stop_write"|(INSERT INTO|UPDATE) public\."layover_plan_stops"/;

// ── The times ────────────────────────────────────────────────────────────────

function times() {
  for (const status of [true, false]) {
    it(`a new flight time is taken on the way back to the airport${status ? "" : " (status switch off)"}`, async () => {
      flags({ layover_safe_return_status_enabled: status });
      const l = await layover();
      assert.equal((await l.goBack()).status, 200);
      assert.equal(l.stored()["status"], status ? "returning" : "active");
      const before = await l.go("GET", "/safety");
      const earlier = await l.report({ kind: "delay", newDepartureTime: at(6) });
      assert.equal(earlier.status, 200, got(earlier));
      same(l.stored()["departure_time"], at(6));
      const now = await l.go("GET", "/safety");
      assert.ok(Date.parse(now.body["hardReturnTime"]) < Date.parse(before.body["hardReturnTime"]), "the deadline is earlier");
      if (status) {
        assert.equal(l.stored()["state"], "RETURNING", "a moved flight does not end the way back");
        assert.equal((await l.edit({ departureTime: at(8) })).status, 404, "an ordinary edit is still for an active layover");
        same(l.stored()["departure_time"], at(6));
      }
    });
  }

  it("a report on a layover that ended meanwhile stores nothing", async () => {
    const l = await layover();
    const [late, ended] = await during(SESSION, () => l.report({ kind: "delay", newDepartureTime: at(6) }), () => l.end());
    assert.equal(ended.status, 200, got(ended));
    assert.equal(late.status, 404, got(late));
    same(l.stored()["departure_time"], at(9));
  });

  it("two edits that do not fit together: the later one is refused, and the layover still departs after it arrives", async () => {
    const l = await layover({ arrivalTime: at(2) });
    const [late, first] = await during(SESSION, () => l.edit({ arrivalTime: at(8) }), () => l.edit({ departureTime: at(5) }));
    assert.equal(first.status, 200, got(first));
    assert.equal(late.status, 400, got(late));
    assert.match(late.body["message"], /Departure must be after arrival/);
    same(l.stored()["arrival_time"], at(2)); same(l.stored()["departure_time"], at(5));
  });

  it("two edits that fit together are both kept", async () => {
    const l = await layover({ arrivalTime: at(2) });
    const [late, first] = await during(SESSION, () => l.edit({ arrivalTime: at(3) }), () => l.edit({ departureTime: at(10) }));
    assert.deepEqual([late.status, first.status], [200, 200], got(late));
    same(l.stored()["arrival_time"], at(3)); same(l.stored()["departure_time"], at(10));
    same(late.body["session"].departureTime, at(10));
  });

  it("a reported time that no longer fits the layover is refused", async () => {
    const l = await layover({ arrivalTime: at(2) });
    const [late, first] = await during(SESSION, () => l.report({ kind: "delay", newDepartureTime: at(5) }), () => l.edit({ arrivalTime: at(6) }));
    assert.equal(first.status, 200, got(first));
    assert.equal(late.status, 400, got(late));
    same(l.stored()["departure_time"], at(9)); same(l.stored()["arrival_time"], at(6));
    assert.equal(l.events("session_updated").filter((m) => m["disruption"]).length, 0, "nothing was recorded");
  });

  it("a reminder on a layover that ended is refused, before and during the request", async () => {
    const l = await layover();
    const kept = await l.go("POST", "/return-deadline", { minutesBefore: 30 });
    assert.equal(kept.status, 200, got(kept));
    same(l.stored()["return_reminder_at"], kept.body["reminderAt"]);
    const [late, ended] = await during(SESSION, () => l.go("POST", "/return-deadline", { minutesBefore: 45 }), () => l.end());
    assert.equal(ended.status, 200, got(ended));
    const after = await l.go("POST", "/return-deadline", { minutesBefore: 45 });
    for (const r of [late, after]) { assert.equal(r.status, 409, got(r)); assert.match(r.body["message"], /This layover has ended/); }
    assert.equal(l.events("return_deadline_set").length, 1);
  });
}

// ── The flights it is linked to ──────────────────────────────────────────────

/** The two flights of a connection, in London where nothing else is said, in this trip. */
async function flightPair(who: string, t: string, via = "LHR") {
  const flight = async (no: string, from: string, to: string, d: number, a: number) => {
    const r = await executeTripCommand(bridge.client, { tripId: t, actorUserId: who, actorRole: "user", commandId: randomUUID(), idempotencyKey: randomUUID(), type: "ADD_TRANSPORT_SEGMENT",
      payload: addFlightSegmentPayload({ carrierCode: "BA", flightNumber: no, departureAirport: from, arrivalAirport: to, scheduledDepartureAt: at(d), scheduledArrivalAt: at(a), bookingRef: "R1" } as any) } as any);
    assert.ok(r.ok, JSON.stringify(r));
    return String((r as any).result.id);
  };
  return { arrivalSegmentId: await flight("286", "SFO", via, -11, -1), departureSegmentId: await flight("1442", via, "EDI", 7, 8.5) };
}
async function connection() {
  const who = person("connecting"), t = trip(who), pair = await flightPair(who, t), onward = pair.departureSegmentId;
  const started = await call(who, "POST", `/trips/${t}/layover-connections`, pair);
  assert.equal(started.status, 201, got(started));
  const id = started.body["session"].id as string;
  return { who, t, onward, id, stored: () => one(`SELECT * FROM layover_sessions WHERE id='${id}'`),
    goBack: () => call(who, "POST", `/airport/sessions/${id}/return-now`, {}),
    edit: (body: Row) => call(who, "PATCH", `/airport/sessions/${id}`, body),
    leaves: (hours: number) => call(who, "POST", `/trips/${t}/flight-segments/${onward}/status`, { estimatedDepartureLocal: wall(hours) }),
    changed: (hours: number, key: string = randomUUID()) => call(who, "PATCH", `/trips/${t}/flight-segments/${onward}`, { departureLocal: wall(hours), arrivalLocal: wall(hours + 1.5) }, { "idempotency-key": key }) };
}
type Connection = Awaited<ReturnType<typeof connection>>;
/** That hour as the clock in London shows it, on the minute. */
function wall(hours: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at(hours))).map((q) => [q.type, q.value]));
  return `${p["year"]}-${p["month"]}-${p["day"]}T${p["hour"]}:${p["minute"]}`;
}
const minute = (x: unknown) => new Date(String(x)).toISOString().slice(0, 16);

function flights() {
  for (const returning of [false, true]) {
    it(`a linked flight that moves takes the layover with it${returning ? ", on the way back too" : ""}`, async () => {
      const c = await connection();
      if (returning) { assert.equal((await c.goBack()).status, 200); assert.equal(c.stored()["status"], "returning"); }
      const reported = await c.leaves(5);
      assert.equal(reported.status, 200, got(reported));
      assert.equal(minute(c.stored()["departure_time"]), minute(at(5)));
      assert.deepEqual(reported.body["outcome"].sessions.map((s: Row) => [s["sessionId"], s["synced"]]), [[c.id, true]]);
      if (returning) assert.equal(c.stored()["state"], "RETURNING", "a moved flight does not end the way back");
    });
  }
  for (const [how, move] of [["reported", (c: Connection) => c.leaves(5)], ["edited in the trip", (c: Connection) => c.changed(5)]] as const) for (const snapshot of [true, false]) {
    it(`an earlier linked flight that is ${how} makes the running timer end earlier${snapshot ? "" : " (snapshot switch off)"}`, async () => {
      flags({ layover_canonical_snapshot_enabled: snapshot });
      const c = await connection();
      assert.equal((await call(c.who, "POST", `/airport/sessions/${c.id}/checkpoints`, { type: "LANDSIDE_EXIT", operationId: randomUUID() })).status, 201);
      const made = await call(c.who, "POST", "/me/safe-return/sessions", { layoverSessionId: c.id, timerMinutes: 480 }), timer = made.body["session"]?.id as string;
      assert.equal(made.status, 201, got(made));
      assert.equal((await call(c.who, "POST", `/me/safe-return/sessions/${timer}/start`, {})).status, 200);
      const ends = () => Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${timer}'`)["timer_end_at"]);
      const before = ends(), moved = await move(c);
      assert.equal(moved.status, 200, got(moved));
      await settled();
      const after = ends();
      const deadline = Date.parse((await call(c.who, "GET", `/airport/sessions/${c.id}/safety`)).body["hardReturnTime"]);
      assert.ok(after < before, "it ends earlier");
      assert.ok(after <= deadline, "and not after the new deadline");
    });
  }
  for (const move of ["leaves", "changed"] as const) for (const snapshot of [true, false]) {
    it(`a linked flight whose timer could not be moved to the earlier time does not say that all is well, and tries again when it is sent again: ${move === "leaves" ? "reported" : "edited in the trip"}${snapshot ? "" : " (snapshot switch off)"}`, async () => {
      flags({ layover_canonical_snapshot_enabled: snapshot });
      const c = await connection(), key = randomUUID();
      assert.equal((await call(c.who, "POST", `/airport/sessions/${c.id}/checkpoints`, { type: "LANDSIDE_EXIT", operationId: randomUUID() })).status, 201);
      const made = await call(c.who, "POST", "/me/safe-return/sessions", { layoverSessionId: c.id, timerMinutes: 480 }), timer = made.body["session"].id as string;
      assert.equal((await call(c.who, "POST", `/me/safe-return/sessions/${timer}/start`, {})).status, 200);
      const ends = () => Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${timer}'`)["timer_end_at"]), before = ends();
      // Sent again by the person, and, for an edit, by an app that did not get the answer.
      const ways = move === "leaves" ? [() => c.leaves(5)] : [() => c.changed(5, key), () => c.changed(5, key), () => c.changed(5)];
      for (const [n, send] of [...ways, ways.at(-1)!].entries()) {
        const moved = await refusing(/UPDATE public\."layover_safe_return_links"/, 99, send);
        assert.deepEqual([minute(c.stored()["departure_time"]), ends()], [minute(at(5)), before], "the layover has the new time, the timer has not");
        if (move === "leaves") {
          assert.deepEqual([moved.status, moved.body["ok"], moved.body["error"], moved.body["retryable"]], [503, false, "degraded_unavailable", true], got(moved));
          assert.match(moved.body["message"], /Safe Return timer/);
          assert.deepEqual(moved.body["outcome"].sessions.map((s: Row) => [s["sessionId"], s["safeReturnTimer"]]), [[c.id, "not_tightened"]]);
        } else {
          assert.deepEqual([moved.status, moved.body["degraded"], moved.body["degradedReasons"], moved.body["layovers"].notUpdated], [200, true, ["layovers_unreadable"], 0], got(moved));
          if (n === 0) assert.equal(moved.body["layovers"].updated, 1);
        }
      }
      assert.equal(rows(`SELECT 1 FROM trip_plan_items WHERE trip_id='${c.t}' AND source_type='layover_session' AND source_id='${c.id}' AND to_char(ends_at,'YYYY-MM-DD HH24:MI')=to_char('${at(5)}'::timestamptz,'YYYY-MM-DD HH24:MI')`).length, 1, "the plan of the trip has the new time all the same");
      const again = await ways[Math.min(1, ways.length - 1)]!();
      assert.deepEqual([again.status, again.body["ok"], again.body["degraded"]], [200, true, undefined], got(again));
      await settled();
      const deadline = Date.parse((await call(c.who, "GET", `/airport/sessions/${c.id}/safety`)).body["hardReturnTime"]);
      assert.ok(ends() < before && ends() <= deadline, "sent again, it moves the timer");
    });
  }
  /** The airports cannot be read from the moment the flight is stored: before that, the request itself needs one for the time zone. */
  async function airportsUnreadable(send: () => Promise<Answer>): Promise<Answer> {
    meeting = { at: /public\."trip_kernel_execute"/, go: async () => { refusal = { at: /FROM public\."airport_profiles"/, left: 99, code: "57014" }; } };
    try {
      const answer = await send();
      await settled();
      assert.ok(refusal && refusal.left < 99, `no airport was read: ${got(answer)}`);
      return answer;
    } finally { meeting = null; refusal = null; }
  }
  for (const move of ["leaves", "changed"] as const) for (const known of ["by its row", "by its code alone"]) {
    it(`a linked flight that moves while the airport, known ${known}, cannot be read does not say that all is well, and tries again when it is sent again: ${move === "leaves" ? "reported" : "edited in the trip"}`, async () => {
      const c = await connection(), key = randomUUID();
      assert.equal((await call(c.who, "POST", `/airport/sessions/${c.id}/checkpoints`, { type: "LANDSIDE_EXIT", operationId: randomUUID() })).status, 201);
      const made = await call(c.who, "POST", "/me/safe-return/sessions", { layoverSessionId: c.id, timerMinutes: 480 }), timer = made.body["session"].id as string;
      assert.equal((await call(c.who, "POST", `/me/safe-return/sessions/${timer}/start`, {})).status, 200);
      if (known === "by its code alone") exec(`UPDATE layover_sessions SET airport_id=NULL,manual_iata='LHR' WHERE id='${c.id}'`);
      const ends = () => Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${timer}'`)["timer_end_at"]), before = ends();
      // An edit is also sent again by an app that did not get the answer, and by the person.
      const ways = move === "leaves" ? [() => c.leaves(5), () => c.leaves(5)] : [() => c.changed(5, key), () => c.changed(5, key), () => c.changed(5)];
      for (const send of ways) {
        const moved = await airportsUnreadable(send);
        assert.deepEqual([minute(c.stored()["departure_time"]), ends()], [minute(at(5)), before], `the layover has the new time, the timer has not: ${got(moved)}`);
        if (move === "leaves") {
          assert.deepEqual([moved.status, moved.body["ok"], moved.body["retryable"], moved.body["outcome"]?.recorded], [503, false, true, true], got(moved));
          assert.match(moved.body["message"], /Safe Return timer/);
        } else assert.deepEqual([moved.status, moved.body["degraded"], moved.body["degradedReasons"]], [200, true, ["layovers_unreadable"]], got(moved));
      }
      const again = await ways.at(-1)!();
      assert.deepEqual([again.status, again.body["ok"], again.body["degraded"]], [200, true, undefined], got(again));
      await settled();
      assert.ok(ends() < before, "sent again, it moves the timer");
    });
  }
  /** The layover itself cannot be read, or cannot be given the new time, once the flight is stored. */
  const LAYOVER_FAILS = { "cannot be read": /^(?!.*UPDATE).*FROM public\."layover_sessions"/is, "cannot be given the new time": /UPDATE public\."layover_sessions"/ };
  for (const move of ["leaves", "changed"] as const) for (const [what, statement] of Object.entries(LAYOVER_FAILS)) {
    it(`a linked flight that moves while its layover ${what} does not say that all is well, and ${move === "leaves" ? "the layover follows when it is reported again" : "sent again, the edit says that the layover has another time"}`, async () => {
      const c = await connection();
      assert.equal((await call(c.who, "POST", `/airport/sessions/${c.id}/checkpoints`, { type: "LANDSIDE_EXIT", operationId: randomUUID() })).status, 201);
      const made = await call(c.who, "POST", "/me/safe-return/sessions", { layoverSessionId: c.id, timerMinutes: 480 }), timer = made.body["session"].id as string;
      assert.equal((await call(c.who, "POST", `/me/safe-return/sessions/${timer}/start`, {})).status, 200);
      const ends = () => Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${timer}'`)["timer_end_at"]), before = ends();
      meeting = { at: /public\."trip_kernel_execute"/, go: async () => { refusal = { at: statement, left: 99, code: "57014" }; } };
      let moved: Answer;
      try { moved = await c[move](5); await settled(); assert.ok(refusal && refusal.left < 99, `nothing was refused: ${got(moved)}`); } finally { meeting = null; refusal = null; }
      if (move === "leaves") assert.deepEqual([moved.status, moved.body["ok"], moved.body["retryable"], moved.body["outcome"]?.recorded], [503, false, true, true], got(moved));
      else assert.deepEqual([moved.status, moved.body["degraded"], moved.body["degradedReasons"]], [200, true, ["layovers_unreadable"]], got(moved));
      const again = await c[move](5);
      assert.deepEqual([again.status, again.body["ok"], again.body["degraded"]], [200, true, undefined], got(again));
      await settled();
      // An edit leaves a layover with a time of its own alone and says so: the person can take the flight's times over there.
      if (move === "changed") { assert.equal(again.body["layovers"]?.notUpdated, 1, got(again)); return; }
      assert.equal(minute(c.stored()["departure_time"]), minute(at(5)), "sent again, the layover has the flight's time");
      assert.ok(ends() < before, "and its timer the new deadline");
    });
  }
  for (const move of ["leaves", "changed"] as const) it(`a linked flight of a layover whose airport is not known moves it as before, and is not answered as a failure: ${move === "leaves" ? "reported" : "edited in the trip"}`, async () => {
    const c = await connection();
    exec(`UPDATE layover_sessions SET airport_id=NULL,manual_iata=NULL WHERE id='${c.id}'`);
    for (let times = 0; times < 2; times += 1) {
      const moved = await c[move](5);
      assert.deepEqual([moved.status, moved.body["ok"], moved.body["degraded"], minute(c.stored()["departure_time"])], [200, true, undefined, minute(at(5))], got(moved));
    }
  });
  it("a flight that is edited in the trip moves a layover on its way back", async () => {
    const c = await connection();
    assert.equal((await c.goBack()).status, 200);
    const edited = await c.changed(5);
    assert.equal(edited.status, 200, got(edited));
    assert.equal(minute(c.stored()["departure_time"]), minute(at(5)));
  });
  it("a flight that moves while the arrival is edited cannot leave a layover that departs before it arrives", async () => {
    const c = await connection();
    const [moved, edited] = await during(/UPDATE public\."layover_sessions"[^;]*departure_time/, () => c.leaves(4), () => c.edit({ arrivalTime: at(6) }));
    assert.equal(edited.status, 200, got(edited));
    assert.equal(moved.status, 200, got(moved));
    assert.equal(moved.body["outcome"].sessions[0].syncRefusal, "inbound_lands_after_onward_departs");
    same(c.stored()["arrival_time"], at(6));
    assert.equal(minute(c.stored()["departure_time"]), minute(at(7)));
  });
}

// ── Disruption ───────────────────────────────────────────────────────────────

const RECORD = /public\."layover_disruption_(record|move)"|INSERT INTO public\."layover_events"[^;]*disruption/;
function disruption(withMigration: boolean) {
  const recorded = (l: Layover) => l.events("session_updated").filter((m) => m["disruption"]).map((m) => m["disruption"].state);
  it("a cancelled flight stays cancelled when a delay reported before it is stored after it", async () => {
    const l = await layover();
    const [late, cancelled] = await during(withMigration ? RECORD : /UPDATE public\."layover_sessions"/, () => l.report({ kind: "delay", newDepartureTime: at(11) }), () => l.report({ kind: "cancellation" }));
    assert.equal(cancelled.status, 200, got(cancelled));
    assert.equal(cancelled.body["disruption"].state, "CANCELLED");
    assert.equal(late.status, 200, got(late));
    assert.equal(late.body["disruption"].state, "CANCELLED", "it is told what is true now");
    assert.equal(late.body["disruption"].previousState, "CANCELLED");
    assert.equal(late.body["recovery"].recoveryNeeded, true);
    assert.deepEqual(recorded(l), ["CANCELLED", "CANCELLED"]);
    const onTime = await l.report({ kind: "on_time" });
    assert.equal(onTime.body["disruption"].state, "CANCELLED", got(onTime));
  });
  if (withMigration) it("a delay and a cancellation at the same moment: one stands on top of the other, and the flight is cancelled", async () => {
    const l = await layover();
    const answers = await together(RECORD, `SELECT FROM layover_sessions WHERE id='${l.id}' FOR UPDATE`, [() => l.report({ kind: "delay", delayMinutes: 90 }), () => l.report({ kind: "cancellation" })]);
    assert.deepEqual(answers.map((a) => a.status), [200, 200]);
    const [first, second] = l.events("session_updated").filter((m) => m["disruption"]).map((m) => m["disruption"]);
    assert.equal(second.previousState, first.state);
    assert.equal(second.state, "CANCELLED");
  });
}

/** The delay is counted from the departure the layover had before the first report, whatever happens to the reports. */
function original() {
  const inTrip = async () => { const who = person("late flight"), t = trip(who); return layover({ tripId: t }, who); };
  const reports = (l: Layover) => l.events("session_updated").filter((m) => m["disruption"]).map((m) => m["disruption"] as Row);
  const delay = (hours: number) => ({ kind: "delay", newDepartureTime: at(hours) });
  /** This answer, and what the layover remembers. */
  const counts = async (l: Layover, answer: Answer, hours: number, minutes: number) => {
    assert.equal(answer.status, 200, got(answer));
    same(answer.body["disruption"].baselineDepartureTime, at(9), "the original departure");
    assert.deepEqual([answer.body["disruption"].event.delayMinutes, answer.body["disruption"].state], [minutes, minutes >= 180 ? "SEVERE_DELAY" : "DELAYED"]);
    const newest = reports(l).at(-1)!;
    same(l.stored()["departure_time"], at(hours));
    same(newest["departureTime"], at(hours), "the last report is about the time that is stored");
    same(newest["baselineDepartureTime"], at(9));
    assert.equal(newest["event"].delayMinutes, minutes);
    const shown = (await l.go("GET", "/overview")).body["disruption"];
    assert.equal(shown.state, newest["state"]);
  };
  for (const kernel of [true, false]) {
    // The second one is answered while the first has stored the new time and does no more: a lost reply, or a server that stopped.
    it(`the same delay sent again before the first report is finished${kernel ? "" : " (trip kernel off)"}`, async () => {
      flags({ trip_kernel_enabled: kernel });
      const l = await inTrip();
      const [first, again] = await during(PLAN_ROW, () => l.report(delay(11)), async () => { const a = await l.report(delay(11)); await counts(l, a, 11, 120); return a; });
      for (const answer of [again, first]) await counts(l, answer, 11, 120);
      await counts(l, await l.report(delay(12.5)), 12.5, 210);
    });
  }
  it("the same delay from two phones, and the later one overtakes", async () => {
    const l = await inTrip();
    for (const answer of await overtaking(PLAN_ROW, () => l.report(delay(11)), () => l.report(delay(11)))) await counts(l, answer, 11, 120);
  });
  it("two different new times from two phones, and the later one overtakes", async () => {
    const l = await inTrip();
    const [early, late] = await overtaking(PLAN_ROW, () => l.report(delay(10)), () => l.report(delay(12.5)));
    await counts(l, late, 12.5, 210);
    assert.equal(early.status, 200, got(early));
    same(early.body["disruption"].baselineDepartureTime, at(9));
  });
  it("a delay whose report the database refused is counted in full when it is sent again", async () => {
    const l = await inTrip();
    const refused = await refusing(RECORD, 1, () => l.report(delay(11)));
    assert.ok(refused.status >= 500, got(refused));
    await counts(l, await l.report(delay(11)), 11, 120);
  });
  it("two different new times at the same moment", async () => {
    const l = await inTrip();
    const answers = await together(SESSION, `SELECT FROM layover_sessions WHERE id='${l.id}' FOR UPDATE`, [() => l.report(delay(10)), () => l.report(delay(12.5))]);
    assert.deepEqual(answers.map((a) => [a.status, a.body["disruption"].event.delayMinutes]), [[200, 60], [200, 210]]);
    const stored = reports(l).map((d) => Math.round((Date.parse(d["departureTime"]) - T0) / H * 2) / 2);
    assert.deepEqual([...stored].sort((a, b) => a - b), [10, 12.5], "each is stored once");
    await counts(l, answers[stored[1] === 10 ? 0 : 1]!, stored[1]!, stored[1] === 10 ? 60 : 210);
  });
  it("a time that was corrected before the first report is stored is the original one", async () => {
    const l = await inTrip();
    const [late, edited] = await during(SESSION, () => l.report(delay(11)), () => l.edit({ departureTime: at(10) }));
    assert.equal(edited.status, 200, got(edited));
    same(late.body["disruption"].baselineDepartureTime, at(10));
    assert.equal(late.body["disruption"].event.delayMinutes, 60);
    assert.equal(late.body["recompute"].scheduleDeltaMinutes, 60);
  });
  it("a new boarding time is stored with the new departure, stays when none is given, and can be taken away", async () => {
    const l = await layover({ boardingTime: at(8.5) });
    assert.equal((await l.report({ ...delay(11), newBoardingTime: at(10.5) })).status, 200);
    same(l.stored()["boarding_time"], at(10.5));
    assert.equal((await l.report(delay(12))).status, 200);
    same(l.stored()["boarding_time"], at(10.5));
    await counts(l, await l.report({ ...delay(12.5), newBoardingTime: null }), 12.5, 210);
    assert.equal(l.stored()["boarding_time"], null);
  });
}

// ── The plan ─────────────────────────────────────────────────────────────────

const museum = { title: "Museum", durationMin: 45, travelMin: 20, insideAirport: false };
const lounge = { title: "Lounge", durationMin: 30, travelMin: 0, insideAirport: true };
async function idea(l: Layover) {
  const found = await l.go("GET", "/experiences");
  assert.equal(found.status, 200, got(found));
  const cards = (found.body["recommendations"] as Row[]).filter((c) => c["available"] && c["insideAirport"]);
  assert.ok(cards.length >= 2, got(found));
  return cards.map((c) => ({ id: c["id"] as string, add: () => l.go("POST", "/stops/from-recommendation", { recommendationId: c["id"], snapshotId: c["contract"].snapshotId }) }));
}

function plan(withMigration: boolean) {
  it("adding an idea again after a lost reply answers with the plan, and it is in it once", async () => {
    const l = await layover({ wantsToLeave: false }), [card] = await idea(l);
    const first = await card!.add(), again = await card!.add();
    assert.equal(first.status, 200, got(first));
    assert.equal(again.status, 200, got(again));
    assert.deepEqual(again.body["stops"].map((s: Row) => s["id"]), first.body["stops"].map((s: Row) => s["id"]));
    assert.equal(l.stops().length, 1);
    assert.equal(l.events("plan_stop_added").length, 1);
  });
  it("the same idea sent twice does not count against a full plan", async () => {
    const l = await layover({ wantsToLeave: false }), [card] = await idea(l);
    assert.equal((await card!.add()).status, 200);
    for (let n = 0; n < 11; n += 1) assert.equal((await l.go("POST", "/stops", lounge)).status, 200);
    assert.equal((await card!.add()).status, 200);
    assert.equal((await l.go("POST", "/stops", lounge)).status, 400);
    assert.equal(l.stops().length, 12);
  });
  if (withMigration) {
    it("a double tap puts an idea in the plan once", async () => {
      const l = await layover({ wantsToLeave: false }), [card] = await idea(l);
      const [a, b] = await during(STOP, card!.add, card!.add);
      assert.deepEqual([a.status, b.status], [200, 200], got(a));
      assert.equal(l.stops().length, 1);
      assert.equal(l.events("plan_stop_added").length, 1);
    });
    it("the same idea and other stops at the same moment: each is in the plan once, each at a place of its own", () => inOneMinute(async () => {
      const l = await layover({ wantsToLeave: false }), [card] = await idea(l);
      for (let n = 0; n < 10; n += 1) assert.equal((await l.go("POST", "/stops", lounge)).status, 200);
      const answers = await together(STOP, `SELECT FROM layover_sessions WHERE id='${l.id}' FOR UPDATE`, [card!.add, card!.add, () => l.go("POST", "/stops", lounge), () => l.go("POST", "/stops", lounge)]);
      assert.deepEqual(answers.slice(0, 2).map((a) => a.status).filter((s) => s !== 200 && s !== 400), []);
      assert.deepEqual(l.stops().map((s) => s["stop_order"]), Array.from({ length: 12 }, (_, n) => n));
      assert.ok(l.stops().filter((s) => s["recommendation_id"]).length <= 1);
      assert.equal(l.events("plan_stop_added").length, 12);
    }));
    it("two stops added at once have two places in the order, and the plan is never longer than twelve", async () => {
      const l = await layover();
      const [a, b] = await during(STOP, () => l.go("POST", "/stops", museum), () => l.go("POST", "/stops", lounge));
      assert.deepEqual([a.status, b.status], [200, 200], got(a));
      assert.deepEqual(l.stops().map((s) => s["stop_order"]), [0, 1]);
      for (let n = 0; n < 9; n += 1) assert.equal((await l.go("POST", "/stops", lounge)).status, 200);
      const [late, twelfth] = await during(STOP, () => l.go("POST", "/stops", lounge), () => l.go("POST", "/stops", lounge));
      assert.equal(twelfth.status, 200, got(twelfth));
      assert.equal(late.status, 400, got(late));
      assert.match(late.body["message"], /at most 12/);
      assert.equal(l.stops().length, 12);
    });
  }
  it("a city stop that is added while the traveller turns back does not come back into the plan", async () => {
    const l = await layover();
    assert.equal((await l.go("POST", "/stops", museum)).status, 200);
    assert.equal((await l.go("POST", "/stops", lounge)).status, 200);
    const [late, back] = await during(STOP, () => l.go("POST", "/stops", { ...museum, title: "Garden" }), l.goBack);
    assert.equal(back.status, 200, got(back));
    assert.equal(late.status, 409, got(late));
    assert.deepEqual(l.stops().map((s) => s["title"]), ["Lounge"]);
    const after = await l.go("POST", "/stops", museum);
    assert.equal(after.status, 409, got(after));
    assert.equal((await l.go("POST", "/stops", { ...lounge, title: "Shower" })).status, 200, "a stop inside the airport is still possible");
    const inside = one(`SELECT id FROM layover_plan_stops WHERE session_id='${l.id}' LIMIT 1`)["id"];
    assert.equal((await l.go("PATCH", `/stops/${inside}`, { insideAirport: false, travelMin: 20 })).status, 409);
    assert.equal(l.stops().filter((s) => !s["inside_airport"]).length, 0);
  });
  it("a stop that was stored just before the traveller turned back is cleared with the others", async () => {
    const l = await layover();
    const [back, added] = await during(SESSION, l.goBack, () => l.go("POST", "/stops", museum));
    assert.equal(added.status, 200, got(added));
    assert.equal(back.status, 200, got(back));
    assert.deepEqual(l.stops(), []);
    assert.equal(back.body["cancelledStopIds"].length, 1);
  });
  it("without the status switch the plan stays open after turning back, as before", async () => {
    flags({ layover_safe_return_status_enabled: false });
    const l = await layover();
    assert.equal((await l.goBack()).status, 200);
    assert.equal((await l.go("POST", "/stops", museum)).status, 200);
  });
  it("the plan of a layover that ended is not changed any more", async () => {
    const l = await layover();
    for (const s of [museum, lounge]) assert.equal((await l.go("POST", "/stops", s)).status, 200);
    const ids = rows<Row>(`SELECT id FROM layover_plan_stops WHERE session_id='${l.id}' ORDER BY stop_order`).map((r) => r["id"] as string);
    const [late, ended] = await during(STOP, () => l.go("POST", "/stops", lounge), () => l.end());
    assert.equal(ended.status, 200, got(ended));
    const before = l.stops();
    for (const r of [late, await l.go("POST", "/stops", lounge), await l.go("PATCH", `/stops/${ids[0]}`, { title: "Zoo" }), await l.go("DELETE", `/stops/${ids[0]}`),
      await l.go("POST", "/stops/reorder", { orderedIds: [...ids].reverse() }), await l.go("POST", "/stops/from-recommendation", { recommendationId: randomUUID() })]) {
      assert.equal(r.status, 409, got(r));
      assert.match(r.body["message"], /This layover has ended/);
    }
    assert.deepEqual(l.stops(), before);
    assert.equal(before.length, 2);
    assert.equal((await l.go("GET", "/stops")).body["stops"].length, 2, "it can still be read");
  });
  it("a checked experience can be started after the screen was read again, and removing its stops lets it go", () => inOneMinute(async () => {
    const l = await layover({ wantsToLeave: false }), cards = await idea(l);
    for (const c of cards.slice(0, 2)) { const r = await c.add(); assert.equal(r.status, 200, got(r)); }
    const ids = (await l.go("GET", "/stops")).body["stops"].map((s: Row) => s["id"]) as string[];
    const select = () => l.go("POST", "/experiences/plan/select", { requestId: randomUUID(), expectedStopIds: ids });
    const chosen = await select();
    assert.equal(chosen.status, 200, got(chosen));
    for (let n = 0; n < 2; n += 1) assert.equal((await l.go("GET", "/overview")).status, 200);
    assert.equal(l.stored()["state"], "PLAN_SELECTED");
    const started = await l.go("POST", "/experiences/plan/start", { requestId: randomUUID(), expectedStopIds: ids, selectedPlanId: chosen.body["plan"].id, confirmed: true });
    assert.equal(started.status, 200, got(started));
    assert.equal(l.stored()["state"], "EXECUTING");

    const m = await layover({ wantsToLeave: false }), other = await idea(m);
    assert.equal((await other[0]!.add()).status, 200);
    const [stop] = (await m.go("GET", "/stops")).body["stops"] as Row[];
    assert.equal((await m.go("POST", "/experiences/plan/select", { requestId: randomUUID(), expectedStopIds: [stop!["id"]] })).status, 200);
    assert.equal((await m.go("DELETE", `/stops/${stop!["id"]}`)).status, 200);
    assert.equal((await m.go("GET", "/overview")).status, 200);
    assert.notEqual(m.stored()["state"], "PLAN_SELECTED", "the plan that was checked is gone");
  }));
  for (const [what, change] of [
    ["one of its stops is changed", (l: Layover, stop: string) => l.go("PATCH", `/stops/${stop}`, { durationMin: 95 })],
    ["the flight leaves too early for it", (l: Layover) => l.edit({ departureTime: at(1.2) })],
  ] as const) it(`a checked experience is let go when ${what}`, () => inOneMinute(async () => {
    const l = await layover({ wantsToLeave: false }), [card] = await idea(l);
    assert.equal((await card!.add()).status, 200);
    const stop = (await l.go("GET", "/stops")).body["stops"][0]["id"] as string;
    const chosen = await l.go("POST", "/experiences/plan/select", { requestId: randomUUID(), expectedStopIds: [stop] });
    assert.equal(chosen.status, 200, got(chosen));
    assert.equal((await l.go("GET", "/overview")).status, 200);
    assert.equal(l.stored()["state"], "PLAN_SELECTED");
    const changed = await change(l, stop);
    assert.equal(changed.status, 200, got(changed));
    for (let n = 0; n < 2; n += 1) assert.equal((await l.go("GET", "/overview")).status, 200);
    assert.equal((await l.go("GET", "/experiences/plan")).body["usable"], false);
    assert.notEqual(l.stored()["state"], "PLAN_SELECTED", "it can no longer be started, so it is no longer chosen");
  }));

  // The layover is certified again every minute, and whoever reads the screen then sees the newer snapshot.
  /** A layover with a checked experience of two stops inside the airport. */
  const checked = async () => {
    const l = await layover({ wantsToLeave: false }), cards = await idea(l);
    for (const c of cards.slice(0, 2)) { const r = await c.add(); assert.equal(r.status, 200, got(r)); }
    const ids = (await l.go("GET", "/stops")).body["stops"].map((s: Row) => s["id"]) as string[];
    const review = () => l.go("POST", "/experiences/plan/select", { requestId: randomUUID(), expectedStopIds: ids });
    const start = (id: string) => l.go("POST", "/experiences/plan/start", { requestId: randomUUID(), expectedStopIds: ids, selectedPlanId: id, confirmed: true });
    const chosen = await review();
    assert.equal(chosen.status, 200, got(chosen));
    return { l, ids, review, start, plan: chosen.body["plan"] as Row };
  };
  for (const minutes of [1, 25]) for (const read of [true, false]) it(`a checked experience can be started ${minutes} min later${read ? ", and the screen was read in between" : ""}`, () => onAClock(async (later) => {
    const { l, start, plan: chosen } = await checked();
    later(minutes * 60_000 + 1_000);
    if (read) {
      assert.equal((await l.go("GET", "/overview")).status, 200);
      assert.notEqual(l.stored()["active_snapshot_id"], chosen["contract"].snapshotId, "it is another snapshot");
      assert.equal(l.stored()["state"], "PLAN_SELECTED");
    }
    const shown = await l.go("GET", "/experiences/plan");
    assert.deepEqual([shown.body["usable"], shown.body["reason"]], [true, null], got(shown));
    const started = await start(chosen["id"]);
    assert.equal(started.status, 200, got(started));
    assert.equal(l.stored()["state"], "EXECUTING");
    const contract = started.body["plan"].contract as Row;
    assert.equal(contract["snapshotId"], l.stored()["active_snapshot_id"], "it is checked again with what is true now");
    assert.equal(contract["hardReturnBy"], chosen["contract"].hardReturnBy);
    assert.ok(Date.parse(contract["expectedAirportReturn"]) > Date.parse(chosen["contract"].expectedAirportReturn), "its times start now");
  }));
  it("an experience can be reviewed again at once when its snapshot is an older one", () => onAClock(async (later) => {
    const { l, review, start } = await checked();
    later(61_000);
    assert.equal((await l.go("GET", "/overview")).status, 200);
    const again = await review();
    assert.equal(again.status, 200, got(again));
    assert.equal((await start(again.body["plan"].id)).status, 200);
  }));
  for (const read of [true, false]) it(`a checked experience is not started when the way back ends earlier${read ? ", and the screen was read in between" : ""}`, () => onAClock(async (later) => {
    const { l, review, start, plan: chosen } = await checked();
    later(61_000);
    assert.equal((await l.edit({ departureTime: at(8.5) })).status, 200);
    if (read) {
      assert.equal((await l.go("GET", "/overview")).status, 200);
      assert.deepEqual([(await l.go("GET", "/experiences/plan")).body["reason"], l.stored()["state"] === "PLAN_SELECTED"], ["snapshot_changed", false]);
    }
    const refused = await start(chosen["id"]);
    assert.deepEqual([refused.status, refused.body["reason"]], [409, "snapshot_changed"], got(refused));
    const again = await review();
    assert.equal(again.status, 200, got(again));
    assert.equal((await start(again.body["plan"].id)).status, 200);
  }));
  it("a checked experience whose terms are worse now is not started", () => onAClock(async (later) => {
    const { l, start, plan: chosen } = await checked(), better = randomUUID();
    exec(`INSERT INTO layover_experience_plans(id,session_id,user_id,version,operation,phase,snapshot_id,stops,contract)
      SELECT '${better}',session_id,user_id,version+1,operation,phase,snapshot_id,stops,jsonb_set(contract,'{confidence}','"BETTER"') FROM layover_experience_plans WHERE id='${chosen["id"]}'`);
    later(61_000);
    const refused = await start(better);
    assert.deepEqual([refused.status, refused.body["reason"]], [409, "plan_terms_changed"], got(refused));
    assert.equal(l.stored()["state"], "PLAN_SELECTED");
  }));

  for (const by of ["the timer", "return now"] as const) it(`on a second trip into the city a city stop can be added, until the next way back (${by})`, async () => {
    const l = await layover(), city = (title: string) => l.go("POST", "/stops", { ...museum, title });
    const back = async () => {
      if (by === "return now") { assert.equal((await l.goBack()).status, 200); return; }
      const made = await call(l.who, "POST", "/me/safe-return/sessions", { layoverSessionId: l.id, timerMinutes: 480 });
      assert.equal(made.status, 201, got(made));
      assert.equal((await call(l.who, "POST", `/me/safe-return/sessions/${made.body["session"].id}/start`, {})).status, 200);
    };
    const no = async (when: string) => { const r = await city("Zoo"); assert.equal(r.status, 409, `${when}: ${got(r)}`); assert.match(r.body["message"], /only stops inside the airport/); };
    await l.left();
    await back();
    await no("on the way back");
    await l.left();
    await no("a second report of leaving, without being back in between");
    await l.arrived();
    await no("at the airport");
    assert.equal((await l.go("POST", "/stops", lounge)).status, 200);
    assert.equal((await l.left()).status, 201);
    const added = await city("Garden");
    assert.equal(added.status, 200, got(added));
    const inside = one(`SELECT id FROM layover_plan_stops WHERE session_id='${l.id}' AND inside_airport`)["id"];
    assert.equal((await l.go("PATCH", `/stops/${inside}`, { insideAirport: false, travelMin: 20 })).status, 200);
    if (by === "the timer" && !withMigration) return; // there is one timer for a layover
    await back();
    await no("on the second way back");
    if (by === "return now") assert.deepEqual(l.stops(), [], "its city stops are cleared as the first time");
  });
  it("a city stop that is added while the traveller turns back a second time does not stay in the plan", async () => {
    const again = async () => { const l = await layover(); await l.left(); await l.goBack(); await l.arrived(); await l.left(); return l; };
    const l = await again();
    const [late, back] = await during(STOP, () => l.go("POST", "/stops", museum), l.goBack);
    assert.deepEqual([late.status, back.status], [409, 200], got(late));
    assert.deepEqual(l.stops(), []);
    const m = await again();
    const [turned, stored] = await during(/INSERT INTO public\."layover_events"/, m.goBack, () => m.go("POST", "/stops", museum));
    assert.deepEqual([turned.status, stored.status], [200, 200], got(stored));
    assert.deepEqual(m.stops(), []);
    assert.equal(turned.body["cancelledStopIds"].length, 1);
  });
}

// ── Sharing ──────────────────────────────────────────────────────────────────

function sharing() {
  for (const status of [true, false]) {
    it(`sharing can be turned off on the way back${status ? "" : " (status switch off)"}`, async () => {
      flags({ layover_safe_return_status_enabled: status });
      const l = await layover();
      assert.equal((await l.go("PATCH", "/share", { enabled: true })).status, 200);
      assert.equal((await l.goBack()).status, 200);
      for (let n = 0; n < 2; n += 1) {
        const off = await l.go("PATCH", "/share", { enabled: false });
        assert.equal(off.status, 200, got(off));
        assert.equal(off.body["session"].shareCityStatus, false);
      }
      assert.equal(l.stored()["share_city_status"], false);
      assert.equal((await l.go("PATCH", "/share", { enabled: true })).status, status ? 404 : 200, "turning it on is for an active layover");
    });
  }
}

// ── The row in the plan of the trip ──────────────────────────────────────────

function tripRow() {
  for (const kernel of [true, false]) describe(kernel ? "written by the trip kernel" : "written directly", () => {
    beforeEach(() => flags({ trip_kernel_enabled: kernel }));
    const inTrip = async () => { const who = person("crew"), t = trip(who); return { t, l: await layover({ tripId: t }, who) }; };
    it("two edits at once leave the plan with the time that the layover has", async () => {
      const { t, l } = await inTrip();
      const [older, newer] = await during(PLAN_ROW, () => l.edit({ departureTime: at(10) }), () => l.edit({ departureTime: at(12) }));
      assert.deepEqual([older.status, newer.status], [200, 200]);
      same(l.stored()["departure_time"], at(12));
      assert.equal(l.planRows(t).length, 1);
      same(l.planRows(t)[0]!["ends_at"], at(12));
    });
    for (const to of ["no trip", "another trip"]) it(`a layover that was put into ${to} does not come back into the first one`, async () => {
      const { t, l } = await inTrip(), next = to === "no trip" ? null : trip(l.who);
      const [older, newer] = await during(PLAN_ROW, () => l.edit({ departureTime: at(10) }), () => l.edit({ tripId: next }));
      assert.deepEqual([older.status, newer.status], [200, 200], got(newer));
      assert.equal(l.stored()["trip_id"], next);
      assert.deepEqual(l.planRows(t), []);
      if (next) { assert.equal(l.planRows(next).length, 1); same(l.planRows(next)[0]!["ends_at"], at(10)); }
    });
    for (const more of [{}, { departureTime: at(10) }]) it(`a layover that two devices put into two trips at once is in the plan of one${Object.keys(more).length ? ", also with a new time" : ""}`, async () => {
      const { t, l } = await inTrip(), b = trip(l.who), c = trip(l.who);
      const [late, first] = await during(SESSION, () => l.edit({ tripId: c, ...more }), () => l.edit({ tripId: b }));
      assert.deepEqual([late.status, first.status], [200, 200], got(late));
      assert.equal(l.stored()["trip_id"], c);
      assert.deepEqual([t, b, c].map((id) => l.planRows(id).length), [0, 0, 1]);
    });
    /** How often a layover is in the plan of each of these trips. */
    const inPlans = (id: string, trips: string[]) => trips.map((t) => rows(`SELECT 1 FROM trip_plan_items WHERE trip_id='${t}' AND source_type='layover_session' AND source_id='${id}' AND removed_at IS NULL`).length);
    const lastLink = (id: string) => one<Row>(`SELECT metadata->'flightLink' AS link FROM layover_events WHERE session_id='${id}' AND metadata ? 'flightLink' ORDER BY created_at DESC LIMIT 1`)["link"] as Row;
    it("a linked layover that is taken out while another device moves it is in no plan", async () => {
      const c = await connection(), a = trip(c.who);
      const [out, moved] = await during(SESSION, () => call(c.who, "DELETE", `/airport/sessions/${c.id}/journey`), () => c.edit({ tripId: a }));
      assert.deepEqual([out.status, moved.status], [200, 200], got(out));
      assert.equal(c.stored()["trip_id"], null);
      assert.deepEqual(inPlans(c.id, [c.t, a]), [0, 0]);
      assert.equal(lastLink(c.id)["previousTripId"], a);
    });
    const toLink = async () => {
      const who = person("linking"), a = trip(who), b = trip(who), t = trip(who), via = airports[1]!, pair = await flightPair(who, t, via);
      const l = await layover({ iata: via, tripId: a, departureTime: at(7) }, who);
      return { a, b, t, l, link: (sides: Row = pair) => l.go("POST", "/journey", { tripId: t, ...sides }), onward: { departureSegmentId: pair.departureSegmentId } };
    };
    it("a layover that is linked to flights while another device moves it is only in the plan of their trip", async () => {
      const { a, b, t, l, link } = await toLink();
      const [linked, moved] = await during(SESSION, link, () => l.edit({ tripId: b }));
      assert.deepEqual([linked.status, moved.status], [200, 200], got(linked));
      assert.equal(l.stored()["trip_id"], t);
      assert.deepEqual(inPlans(l.id, [a, b, t]), [0, 0, 1]);
      assert.equal(lastLink(l.id)["previousTripId"], b);
    });
    it("a time that is edited while the other side is linked to a flight is kept", async () => {
      const { l, t, link, onward } = await toLink();
      const [linked, edited] = await during(SESSION, () => link(onward), () => l.edit({ arrivalTime: at(1) }));
      assert.deepEqual([linked.status, edited.status], [200, 200], got(linked));
      same(l.stored()["arrival_time"], at(1));
      same(l.planRows(t)[0]!["starts_at"], at(1));
    });
    it("a layover that ends, or turns back, while it is linked or taken out gets that answer", async () => {
      const { a, l, link } = await toLink();
      const [late, ended] = await during(SESSION, link, () => l.end());
      assert.deepEqual([late.status, late.body["reason"], ended.status], [409, "session_not_active", 200], got(late));
      assert.deepEqual([l.stored()["trip_id"], l.stored()["arrival_segment_id"]], [a, null]);
      const c = await connection();
      const [out, back] = await during(SESSION, () => call(c.who, "DELETE", `/airport/sessions/${c.id}/journey`), c.goBack);
      assert.deepEqual([out.status, out.body["reason"], back.status], [409, "session_not_active", 200], got(out));
      assert.match(out.body["message"], /on your way back/);
      assert.deepEqual([c.stored()["trip_id"], inPlans(c.id, [c.t])], [c.t, [1]]);
    });
    for (const then of ["", "turned back", "completed", "cancelled"]) it(`a layover that is put back while it is moved is in the plan of its trip again${then && `, also when it is ${then} right after`}`, async () => {
      const { t: a, l } = await inTrip(), b = trip(l.who);
      const [moved, back] = await during(PLAN_ROW, () => l.edit({ tripId: b }), async () => {
        const answer = await l.edit({ tripId: a });
        if (then) assert.equal((await (then === "turned back" ? l.goBack() : l.end(then))).status, 200);
        return answer;
      });
      assert.deepEqual([moved.status, back.status], [200, 200], got(moved));
      assert.equal(l.stored()["trip_id"], a);
      assert.deepEqual(inPlans(l.id, [a, b]), [1, 0]);
      assert.equal(l.planRows(a)[0]!["status"], then === "completed" ? "done" : then === "cancelled" ? "cancelled" : "confirmed");
    });
    it("what its traveller had made of the row is kept when the layover is put back while it is moved", async () => {
      const { t: a, l } = await inTrip(), b = trip(l.who);
      exec(`UPDATE trip_plan_items SET notes='meet at the gate', privacy_scope='private', visibility='private' WHERE source_id='${l.id}'`);
      await during(PLAN_ROW, () => l.edit({ tripId: b }), async () => { const answer = await l.edit({ tripId: a }); await l.goBack(); return answer; });
      assert.deepEqual(one(`SELECT notes,privacy_scope FROM trip_plan_items WHERE source_id='${l.id}' AND removed_at IS NULL`), { notes: "meet at the gate", privacy_scope: "private" });
    });
    for (const then of ["turned back", "completed"]) it(`a layover that is ${then} while it is moved is in the plan of its new trip`, async () => {
      const { t: a, l } = await inTrip(), b = trip(l.who);
      if (then === "turned back") { await l.edit({ tripId: b }); await l.edit({ tripId: a }); } // it has been there before
      const [moved, other] = await during(PLAN_ROW, () => l.edit({ tripId: b }), () => (then === "completed" ? l.end() : l.goBack()));
      assert.deepEqual([moved.status, other.status], [200, 200], got(moved));
      assert.deepEqual(inPlans(l.id, [a, b]), [0, 1]);
      assert.equal(l.planRows(b)[0]!["status"], then === "completed" ? "done" : "confirmed");
    });
    it("the row itself stays when the layover is put back before it was taken out of the plan", async () => {
      const { t: a, l } = await inTrip(), b = trip(l.who), row = () => rows(`SELECT id FROM trip_plan_items WHERE trip_id='${a}' AND source_id='${l.id}'`), was = row();
      const [moved, back] = await during(/FROM public\."trip_plan_items"/, () => l.edit({ tripId: b }), () => l.edit({ tripId: a }));
      assert.deepEqual([moved.status, back.status], [200, 200], got(moved));
      assert.deepEqual([row(), inPlans(l.id, [a, b])], [was, [1, 0]]);
    });
    it("a layover that ends the moment it was linked is done in the plan of its new trip", async () => {
      const { a, t, l, link } = await toLink();
      const [linked, ended] = await during(/INSERT INTO public\."layover_events"/, link, () => l.end());
      assert.deepEqual([linked.status, ended.status], [200, 200], got(linked));
      assert.deepEqual([inPlans(l.id, [a, t]), l.planRows(t)[0]!["status"]], [[0, 1], "done"]);
    });
    it("a row that its traveller took out while the layover was moved and put back stays out", async () => {
      const { t: a, l } = await inTrip(), b = trip(l.who);
      await during(PLAN_ROW, () => l.edit({ tripId: b }), async () => {
        await l.edit({ tripId: a });
        await l.goBack();
        exec(`UPDATE trip_plan_items SET removed_at=now() WHERE source_id='${l.id}' AND removed_at IS NULL`);
      });
      assert.deepEqual([l.stored()["trip_id"], inPlans(l.id, [a, b])], [a, [0, 0]]);
    });
    it("a row that its traveller took out of the plan on the way back stays out", async () => {
      const { t, l } = await inTrip();
      assert.equal((await l.goBack()).status, 200);
      exec(`UPDATE trip_plan_items SET removed_at=now() WHERE source_id='${l.id}' AND removed_at IS NULL`);
      assert.equal((await l.report({ kind: "delay", newDepartureTime: at(10) })).status, 200);
      assert.deepEqual(l.planRows(t), []);
    });
    it("a layover that ended while its times were edited is done in the plan", async () => {
      const { t, l } = await inTrip();
      const [, ended] = await during(PLAN_ROW, () => l.edit({ departureTime: at(10) }), () => l.end());
      assert.equal(ended.status, 200, got(ended));
      assert.deepEqual(l.planRows(t).map((r) => r["status"]), ["done"]);
    });
    it("ending again after a lost reply gets the same answer and finishes what was left", async () => {
      const { t, l } = await inTrip();
      const first = await refusing(PLAN_ROW, 3, () => l.end("completed", { passportStamp: true }));
      assert.equal(first.status, 200, got(first));
      assert.deepEqual(l.planRows(t).map((r) => r["status"]), ["confirmed"]);
      const again = await l.end("completed", { passportStamp: true });
      assert.equal(again.status, 200, got(again));
      assert.deepEqual([again.body["ok"], again.body["outcome"], again.body["session"].status], [true, "completed", "completed"]);
      assert.deepEqual(l.planRows(t).map((r) => r["status"]), ["done"]);
      await l.end("completed", { passportStamp: true });
      assert.equal(l.events("session_completed").length, 1);
      assert.equal(l.events("passport_seam_emitted").length, 1);
      assert.equal(scalar(`SELECT count(*) FROM layover_outcomes WHERE session_id='${l.id}'`), "1");
      const other = await l.end("cancelled");
      assert.equal(other.status, 404, got(other));
      assert.match(other.body["message"], /already ended as completed/);
      assert.equal(l.stored()["status"], "completed");
    });
  });
}

// ── Starting one ─────────────────────────────────────────────────────────────

function starting(withMigration: boolean) {
  it("starting the same layover again after a lost reply gives back the first one, also in the trip", async () => {
    const who = person("again"), t = trip(who), body = typed({ tripId: t });
    const first = await call(who, "POST", "/airport/sessions", body), again = await call(who, "POST", "/airport/sessions", body);
    assert.equal(first.status, 201, got(first));
    assert.equal(again.status, 200, got(again));
    assert.equal(again.body["existed"], true);
    assert.equal(again.body["session"].id, first.body["session"].id);
    assert.equal(scalar(`SELECT count(*) FROM layover_sessions WHERE user_id='${who}'`), "1");
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${t}' AND source_type='layover_session'`), "1");
    assert.equal(scalar(`SELECT count(*) FROM layover_events WHERE user_id='${who}' AND event_type='session_created'`), "1");
    assert.deepEqual([first.body["safeReturnSuggested"], again.body["safeReturnSuggested"]], [true, true]);
    assert.equal(scalar(`SELECT count(*) FROM layover_events WHERE user_id='${who}' AND event_type='safe_return_suggested'`), "1");
  });
  it("another layover, somebody else's, and one after the first ended are new", async () => {
    const who = person("again"), other = person("again"), ids = new Set<string>();
    const make = async (by: string, over: Row = {}) => { const r = await call(by, "POST", "/airport/sessions", typed(over)); assert.equal(r.status, 201, got(r)); ids.add(r.body["session"].id); return r.body["session"].id as string; };
    const first = await make(who);
    await make(other); await make(who, { departureTime: at(8) }); await make(who, { wantsToLeave: false }); await make(who, { iata: airports[1] }); await make(who, { boardingTime: at(8.5) });
    assert.equal((await call(who, "DELETE", `/airport/sessions/${first}`, { outcome: "cancelled" })).status, 200);
    await make(who);
    assert.equal(ids.size, 7);
  });
  for (const kept of [true, false]) it(`corrected bag or connection details are not lost when the first reply was${kept ? "" : " (details not stored)"}`, async () => {
    flags({ layover_constraints_enabled: kept });
    const who = person("corrects"), start = (over: Row = {}) => call(who, "POST", "/airport/sessions", typed(over));
    const details = (id: string) => rows<Row>(`SELECT version,baggage_mode,recheck_required,airport_change_required FROM layover_constraints WHERE session_id='${id}' ORDER BY version`).map((r) => [r["baggage_mode"], r["recheck_required"], r["airport_change_required"]]);
    const first = await start(), id = first.body["session"].id as string, ids = new Set([id]);
    for (const over of [{ airportChangeRequired: true }, { recheckRequired: true }, { baggageMode: "CARRY_ON_ONLY" }, { baggageMode: "CARRY_ON_ONLY", recheckRequired: undefined, airportChangeRequired: undefined }]) {
      const corrected = await start(over), again = await start(over), what = typed(over) as Row, made = corrected.body["session"].id as string;
      assert.deepEqual([corrected.status, again.status], [201, 200], got(corrected));
      assert.equal(again.body["session"].id, made);
      ids.add(made);
      assert.deepEqual(details(made), kept ? [[what["baggageMode"], what["recheckRequired"] ?? null, what["airportChangeRequired"] ?? null]] : []);
    }
    assert.equal(ids.size, 5);
    if (kept) assert.equal((await call(who, "PUT", `/airport/sessions/${id}/constraints`, { airportChangeRequired: true })).status, 200);
    const repeated = await start();
    assert.deepEqual([repeated.status, repeated.body["session"].id], [200, id], got(repeated));
    if (kept) assert.deepEqual([details(id).length, details(id)[1]![2], repeated.body["constraints"].version], [2, true, 2], "what was changed since then stands");
    exec(`UPDATE layover_events SET metadata=metadata-'stated' WHERE session_id='${id}' AND event_type='session_created'`);
    assert.equal((await start()).status, 201, "one that does not say what was typed for it is not taken for the same");
  });
  for (const kept of [true, false]) it(`a repeated start without a bag mode is the same layover${kept ? "" : " (details not stored)"}`, async () => {
    flags({ layover_constraints_enabled: kept });
    const ids = new Set<string>(), who = person("no_mode");
    for (const over of [{ recheckRequired: false }, { airportChangeRequired: true }, { recheckRequired: false, checkedBags: true }, {}]) {
      const body = typed({ baggageMode: undefined, recheckRequired: undefined, airportChangeRequired: undefined, checkedBags: false, ...over });
      const first = await call(who, "POST", "/airport/sessions", body), again = await call(who, "POST", "/airport/sessions", body);
      assert.deepEqual([first.status, again.status], [201, 200], got(again));
      assert.equal(again.body["session"].id, first.body["session"].id);
      ids.add(first.body["session"].id);
    }
    assert.equal(ids.size, 4, "other bags are another layover");
  });
  if (withMigration) it("two starts at the same moment make one layover", async () => {
    const who = person("twice"), t = trip(who), go = () => call(who, "POST", "/airport/sessions", typed({ tripId: t }));
    const answers = await together(/public\."layover_session_start"/, `SELECT FROM profiles WHERE id='${who}' FOR UPDATE`, [go, go]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 201], answers.map(got).join());
    assert.equal(new Set(answers.map((a) => a.body["session"].id)).size, 1);
    for (const [table, where] of [["layover_sessions", `user_id='${who}'`], ["trip_plan_items", `trip_id='${t}'`], ["layover_events", `user_id='${who}' AND event_type='session_created'`]]) assert.equal(scalar(`SELECT count(*) FROM ${table} WHERE ${where}`), "1", table);
  });
  if (withMigration) it("a double tap starts one layover", async () => {
    const who = person("twice"), t = trip(who), go = () => call(who, "POST", "/airport/sessions", typed({ tripId: t }));
    const [a, b] = await during(/public\."layover_session_start"/, go, go);
    assert.deepEqual([a.status, b.status], [200, 201], got(a));
    assert.equal(a.body["session"].id, b.body["session"].id);
    assert.equal(scalar(`SELECT count(*) FROM trip_plan_items WHERE trip_id='${t}' AND source_type='layover_session'`), "1");
  });
}

// ── Asking the trip chat ─────────────────────────────────────────────────────

function chat() {
  const inChat = async () => {
    const who = person("asks"), t = trip(who), thread = randomUUID();
    exec(`INSERT INTO message_threads(id,thread_type,trip_id) VALUES('${thread}','trip','${t}');
      INSERT INTO message_thread_members(thread_id,user_id,role) VALUES('${thread}','${who}','member') ON CONFLICT DO NOTHING`);
    const l = await layover({ tripId: t }, who);
    return { l, ask: (key?: string, message = "Coffee in the city?") => l.go("POST", "/telegraph", { message, ...(key ? { clientId: key } : {}) }), sent: () => Number(scalar(`SELECT count(*) FROM messages WHERE thread_id='${thread}'`)) };
  };
  it("the same question sent again is in the chat once", async () => {
    const c = await inChat(), key = randomUUID();
    const first = await c.ask(key), again = await c.ask(key);
    assert.deepEqual([first.body["posted"], again.body["posted"]], [true, true], got(again));
    assert.equal(c.sent(), 1);
    assert.equal(c.l.events("telegraph_suggestion_sent").length, 1);
    assert.equal((await c.ask(randomUUID())).body["posted"], true);
    assert.equal(c.sent(), 2, "another question is another message");
  });
  it("the key of one question does not pass another one off as sent", async () => {
    const c = await inChat(), key = randomUUID();
    assert.equal((await c.ask(key)).body["posted"], true);
    const other = await c.ask(key, "Is there a pool?");
    assert.deepEqual([other.body["posted"], other.body["postFailure"]], [false, "key_reused"], got(other));
    assert.equal(c.sent(), 1);
  });
  it("a double tap asks once", async () => {
    const c = await inChat(), key = randomUUID();
    const [a, b] = await during(/INSERT INTO public\."messages"/, () => c.ask(key), () => c.ask(key));
    assert.deepEqual([a.body["posted"], b.body["posted"]], [true, true], got(a));
    assert.equal(c.sent(), 1);
    assert.equal(c.l.events("telegraph_suggestion_sent").length, 1);
  });
  it("an app without a key, and a server without the switch, send as before", async () => {
    const c = await inChat();
    await c.ask(); await c.ask();
    assert.equal(c.sent(), 2);
    flags({ telegraph_idempotent_send_enabled: false });
    const key = randomUUID();
    await c.ask(key); await c.ask(key);
    assert.equal(c.sent(), 4);
  });
}

// ── The Safe Return timer ────────────────────────────────────────────────────

function timers(withMigration: boolean, withMove = false) {
  const timer = (l: Layover) => call(l.who, "POST", "/me/safe-return/sessions", { layoverSessionId: l.id, timerMinutes: 480 });
  const on = (l: Layover, id: string, what: string) => call(l.who, "POST", `/me/safe-return/sessions/${id}/${what}`, {});
  const all = (l: Layover) => rows<Row>(`SELECT status FROM safe_return_sessions WHERE user_id='${l.who}' ORDER BY created_at`).map((r) => r["status"]);
  const shown = async (l: Layover) => (await l.go("GET", "/safe-return")).body["session"];
  it("a timer that was cancelled can be set up again", async () => {
    const l = await layover();
    assert.equal((await l.left()).status, 201);
    const first = await timer(l);
    assert.equal(first.status, 201, got(first));
    assert.equal((await timer(l)).status, 409, "one at a time");
    for (let n = 0; n < 2; n += 1) {
      const open = (await shown(l)).id as string;
      assert.equal((await on(l, open, "cancel")).status, 200);
      assert.equal((await shown(l)).status, "cancelled");
      const again = await timer(l);
      assert.equal(again.status, 201, got(again));
      assert.equal((await shown(l)).id, again.body["session"].id);
    }
    assert.deepEqual(all(l), ["cancelled", "cancelled", "pending"]);
    const [open] = [(await shown(l)).id];
    assert.equal((await on(l, open, "start")).status, 200);
    assert.equal(l.stored()["status"], "returning");
  });
  it("a second trip into the city gets a second timer, and the first return stays on record", async () => {
    const l = await layover();
    await l.left();
    const first = (await timer(l)).body["session"].id as string;
    assert.equal((await on(l, first, "start")).status, 200);
    assert.equal((await l.arrived()).status, 201);
    assert.deepEqual(all(l), ["safe"]);
    assert.equal((await l.left()).status, 201);
    const second = await timer(l);
    assert.equal(second.status, withMigration ? 201 : 409, got(second));
    assert.equal(scalar(`SELECT count(*) FROM layover_safe_return_links WHERE layover_session_id='${l.id}' AND return_started_at IS NOT NULL`), "1");
    if (!withMigration) return;
    assert.equal((await on(l, second.body["session"].id, "start")).status, 200);
    const arrived = await l.arrived();
    assert.deepEqual([arrived.status, arrived.body["safeReturn"].closed], [201, true], got(arrived));
    assert.deepEqual(all(l), ["safe", "safe"]);
  });
  it("an earlier flight reported on the way back makes the running timer end earlier", async () => {
    const l = await layover();
    await l.left();
    const made = await timer(l);
    assert.equal((await on(l, made.body["session"].id, "start")).status, 200);
    const reported = await l.report({ kind: "delay", newDepartureTime: at(7) });
    assert.equal(reported.status, 200, got(reported));
    const end = one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${made.body["session"].id}'`)["timer_end_at"];
    assert.ok(Date.parse(end) < Date.parse(made.body["session"].timerEndAt), `${end} is before ${made.body["session"].timerEndAt}`);
  });
  it("the timer follows an earlier flight also when the database had to break off the first tries", async () => {
    const l = await layover();
    await l.left();
    const made = await timer(l), id = made.body["session"].id as string;
    assert.equal((await on(l, id, "start")).status, 200);
    const reported = await refusing(/UPDATE public\."layover_safe_return_links"/, 2, () => l.report({ kind: "delay", newDepartureTime: at(7) }), "40P01");
    assert.equal(reported.status, 200, got(reported));
    assert.ok(Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${id}'`)["timer_end_at"]) < Date.parse(made.body["session"].timerEndAt));
  });
  it("a report whose timer could not be moved to the earlier time does not say that all is well", async () => {
    const l = await layover();
    await l.left();
    const made = await timer(l), id = made.body["session"].id as string;
    assert.equal((await on(l, id, "start")).status, 200);
    const ends = () => Date.parse(one(`SELECT timer_end_at FROM safe_return_sessions WHERE id='${id}'`)["timer_end_at"]);
    const before = ends(), report = () => l.report({ kind: "delay", newDepartureTime: at(7) });
    const answer = await refusing(/UPDATE public\."layover_safe_return_links"/, 99, report);
    assert.equal(ends(), before, "the timer still has the later time");
    assert.deepEqual([answer.status, answer.body["ok"], answer.body["error"]], [503, false, "degraded_unavailable"], got(answer));
    assert.match(answer.body["message"], /Safe Return timer/);
    same(l.stored()["departure_time"], at(7));
    assert.ok(Date.parse(answer.body["recompute"].after.hardReturnTime) < before, "and says when to be back");
    assert.equal(answer.body["disruption"].stateRecorded, true);
    const again = await report();
    assert.deepEqual([again.status, again.body["ok"]], [200, true], got(again));
    assert.ok(ends() <= Date.parse(again.body["recompute"].after.hardReturnTime), "sent again, it moves the timer");
  });
  // With 4490 the new time and its report are stored in one step, or neither.
  if (!withMove) it("a report that could not be recorded, and whose timer could not be moved either, says both", async () => {
    const l = await layover();
    await l.left();
    const made = await timer(l);
    assert.equal((await on(l, made.body["session"].id, "start")).status, 200);
    const REPORT = /public\."layover_disruption_record"|INSERT INTO public\."layover_events"[^;]*disruption/, LINK = /UPDATE public\."layover_safe_return_links"/;
    const neither = await refusing(new RegExp(`${REPORT.source}|${LINK.source}`), 99, () => l.report({ kind: "delay", newDepartureTime: at(7) }));
    assert.deepEqual([neither.status, neither.body["ok"], neither.body["disruption"].stateRecorded], [500, false, false], got(neither));
    assert.match(neither.body["message"], /could not record it\. Your Safe Return timer could not be checked/);
    same(l.stored()["departure_time"], at(7));
    const other = await layover();
    await other.left();
    assert.equal((await on(other, (await timer(other)).body["session"].id, "start")).status, 200);
    const unrecorded = await refusing(REPORT, 99, () => other.report({ kind: "delay", newDepartureTime: at(7) }));
    assert.equal(unrecorded.status, 500, got(unrecorded));
    assert.doesNotMatch(unrecorded.body["message"], /Safe Return/, "the timer has the new time");
  });
  if (!withMigration) return;
  /** As the server from before 4477 stores a link, and as this one does. */
  const another = (l: Layover) => { const id = randomUUID(); exec(`INSERT INTO safe_return_sessions(id,user_id,status,timer_end_at) VALUES('${id}','${l.who}','pending','${at(5)}')`); return id; };
  const linkOf = (l: Layover, id: string) => one(`SELECT s.id AS layover_session_id,t.id AS safe_return_session_id,t.user_id,t.timer_end_at AS certified_deadline,'{}'::jsonb AS certification FROM layover_sessions s,safe_return_sessions t WHERE s.id='${l.id}' AND t.id='${id}'`);
  const before = async (l: Layover, id: string) => (await bridge.client.from("layover_safe_return_links").insert(linkOf(l, id))).error as Row | null;
  const now = async (l: Layover, id: string) => (await bridge.client.rpc("layover_safe_return_link_next", { p_link: linkOf(l, id) })).error as Row | null;
  /** Without the older rule of one open timer for a person, which would answer first, and which does not know a missed one. */
  const withoutTheOlderRule = async (what: () => Promise<void>) => {
    const index = scalar("SELECT pg_get_indexdef('public.safe_return_sessions_one_open_per_user'::regclass)");
    exec("DROP INDEX safe_return_sessions_one_open_per_user");
    try { await what(); } finally { exec("UPDATE safe_return_sessions SET status=CASE status WHEN 'active' THEN 'safe' ELSE 'cancelled' END WHERE status IN ('pending','active')"); exec(index!); } // a running timer whose time is over cannot be cancelled (4505)
  };
  it("the older rule comes back after timers whose time is over, and leaves none of them open", async () => {
    const l = await layover(), open = () => scalar(`SELECT count(*) FROM safe_return_sessions WHERE user_id='${l.who}' AND status IN ('pending','active')`);
    await withoutTheOlderRule(async () => {
      for (let n = 0; n < 2; n += 1) exec(`INSERT INTO safe_return_sessions(user_id,status,timer_end_at) VALUES('${l.who}','active',now()-interval '1 minute')`);
      assert.equal(open(), "2");
    });
    assert.equal(open(), "0");
    assert.match(scalar("SELECT pg_get_indexdef('public.safe_return_sessions_one_open_per_user'::regclass)") ?? "", /UNIQUE/);
  });
  for (const status of ["pending", "active", "missed"]) it(`there is no second timer for a layover while the first one is ${status}`, () => withoutTheOlderRule(async () => {
    const l = await layover();
    await l.left();
    const first = (await timer(l)).body["session"].id as string;
    if (status !== "pending") assert.equal((await on(l, first, "start")).status, 200);
    if (status === "missed") exec(`UPDATE safe_return_sessions SET status='missed',last_prompt_at=now() WHERE id='${first}'`);
    const refused = await now(l, another(l));
    assert.deepEqual([refused?.["code"], refused?.["message"]], ["23505", "layover_safe_return_timer_open"]);
    assert.equal((await shown(l)).id, first);
  }));
  it("two timers for a layover at the same moment: one is kept", () => withoutTheOlderRule(async () => {
    const l = await layover();
    await l.left();
    assert.equal((await on(l, (await timer(l)).body["session"].id, "cancel")).status, 200);
    for (const add of [now, before]) {
      if (add === before) exec(`DELETE FROM layover_safe_return_links WHERE layover_session_id='${l.id}'`);
      const ids = [another(l), another(l)];
      const errors = await together(/public\."layover_safe_return_link(_next|s)"/, `SELECT FROM layover_sessions WHERE id='${l.id}' FOR UPDATE`, ids.map((id) => () => add(l, id)));
      assert.deepEqual(errors.map((e) => e?.["code"] ?? null).sort(), ["23505", null], JSON.stringify(errors));
      assert.equal(scalar(`SELECT count(*) FROM layover_safe_return_links WHERE layover_session_id='${l.id}' AND safe_return_session_id IN ('${ids.join("','")}')`), "1");
    }
  }));
  it("a server from before this update gets the answer it knows, and never a layover with two links", () => withoutTheOlderRule(async () => {
    const l = await layover();
    await l.left();
    const first = (await timer(l)).body["session"].id as string;
    assert.equal((await on(l, first, "cancel")).status, 200);
    assert.equal((await before(l, another(l)))?.["code"], "23505", "after a cancelled timer");
    exec(`UPDATE safe_return_sessions SET status='cancelled' WHERE user_id='${l.who}'`);
    const second = (await timer(l)).body["session"].id as string;
    assert.equal(scalar(`SELECT string_agg(safe_return_session_id::text,',') FROM layover_safe_return_links WHERE layover_session_id='${l.id}'`), second, "a timer that never ran leaves no link");
    assert.equal((await on(l, second, "start")).status, 200);
    assert.equal((await l.arrived()).status, 201);
    assert.equal((await before(l, another(l)))?.["code"], "23505", "after a return");
  }));
  it("a return that was made keeps the deadline it was made with", async () => {
    const l = await layover();
    await l.left();
    const first = (await timer(l)).body["session"].id as string, record = () => one(`SELECT certified_deadline,certification,return_started_at FROM layover_safe_return_links WHERE safe_return_session_id='${first}'`);
    assert.equal((await on(l, first, "start")).status, 200);
    assert.equal((await l.arrived()).status, 201);
    const made = record();
    await l.left();
    const second = await timer(l);
    assert.equal((await l.report({ kind: "delay", newDepartureTime: at(6) })).status, 200);
    assert.deepEqual(record(), made);
    assert.ok(Date.parse((await shown(l)).timerEndAt) < Date.parse(second.body["session"].timerEndAt), "the open one follows");
    const row = () => one(`SELECT xmin::text,ctid::text FROM layover_safe_return_links WHERE safe_return_session_id='${first}'`), stored = row();
    for (let n = 0; n < 2; n += 1) await shown(l);
    assert.deepEqual(row(), stored, "reading the screen does not write it again");
  });
  it("a new timer and an earlier flight at the same moment do not block each other", async () => {
    const l = await layover();
    await l.left();
    assert.equal((await on(l, (await timer(l)).body["session"].id, "cancel")).status, 200);
    const next = another(l), first = await pool.connect();
    try {
      await first.query("BEGIN");
      await first.query(`SELECT FROM layover_sessions WHERE id='${l.id}' FOR UPDATE`);
      const linked = now(l, next);
      for (let looks = 0; ; looks += 1) {
        assert.ok(looks < 5_000, "the link never waited");
        if (Number((await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rows[0].n) === 1) break;
        await new Promise((ok) => setTimeout(ok, 1));
      }
      await first.query(`UPDATE layover_safe_return_links SET certified_deadline=certified_deadline-interval '1 hour' WHERE layover_session_id='${l.id}'`);
      await first.query("COMMIT");
      assert.equal(await linked, null);
    } finally { await first.query("ROLLBACK"); first.release(); }
    assert.equal(scalar(`SELECT string_agg(safe_return_session_id::text,',') FROM layover_safe_return_links WHERE layover_session_id='${l.id}'`), next);
  });
}

// ── 4477 itself ──────────────────────────────────────────────────────────────

function migration() {
  const links = () => scalar("SELECT md5(string_agg(l::text,';' ORDER BY safe_return_session_id)) FROM layover_safe_return_links l");
  it("can run again and be taken out without touching a row, but not while a layover has two timers on record", () => {
    const two = "SELECT count(*) FROM (SELECT FROM layover_safe_return_links GROUP BY layover_session_id HAVING count(*)>1) l";
    assert.notEqual(scalar(two), "0", "the checks above made some");
    const before = links();
    run(file(MIGRATION));
    const refused = psql(file(ROLLBACK));
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ROLLBACK REFUSED \(4477\): \d+ layover\(s\) have more than one Safe Return timer/);
    assert.equal(links(), before);
    assert.equal(installed(), true);
    exec(`DELETE FROM layover_safe_return_links l USING layover_safe_return_links n WHERE n.layover_session_id=l.layover_session_id AND (n.created_at,n.safe_return_session_id)>(l.created_at,l.safe_return_session_id)`);
    const kept = links();
    run(file(ROLLBACK));
    assert.equal(installed(), false);
    assert.equal(links(), kept);
    run(file(MIGRATION));
    assert.equal(links(), kept);
  });
}

// ── 4490 itself ──────────────────────────────────────────────────────────────

function moveMigration() {
  const all = () => scalar("SELECT md5(string_agg(e::text,';' ORDER BY id)) FROM layover_events e");
  it("can run again and be taken out without touching a row, and is not taken out twice or when it was changed later", () => {
    const before = all(), refusedWith = (sql: string, why: RegExp) => { const r = psql(sql); assert.notEqual(r.status, 0); assert.match(r.stderr, why); };
    run(file(MOVE));
    const text = one<{ text: string }>("SELECT pg_get_functiondef('public.layover_disruption_move(uuid,uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure) AS text").text;
    exec(text.replace("DECLARE s ", "/* later */ DECLARE s "));
    refusedWith(file(MOVE_ROLLBACK), /ROLLBACK REFUSED \(4490\): layover_disruption_move is not the text of 4490/);
    refusedWith(file(MOVE), /PRECONDITION FAILED \(4490\)/);
    exec(text);
    run(file(MOVE_ROLLBACK));
    assert.equal(moveInstalled(), false);
    refusedWith(file(MOVE_ROLLBACK), /ROLLBACK REFUSED \(4490\): it is not installed/);
    run(file(MOVE));
    assert.equal(all(), before);
  });
}

for (const [name, withMigration, withMove] of [["the database without 4477", false, false], ["with 4477", true, false], ["with 4477 and 4490", true, true]] as const) {
  describe(`a layover keeps the last decision: ${name}`, { skip }, () => {
    const copy = `layover_decisions_${process.pid}_${withMove ? "move" : withMigration ? "with" : "without"}`;
    before(() => open(copy, withMigration, withMove));
    beforeEach(() => flags(ON));
    after(() => close(copy));
    describe("times", times);
    describe("disruption", () => disruption(withMigration));
    if (withMove) {
      describe("original departure", original);
      describe("Safe Return", () => timers(withMigration, withMove));
      describe("the update", moveMigration);
      return;
    }
    describe("linked flights", flights);
    describe("plan", () => plan(withMigration));
    describe("sharing", sharing);
    describe("trip row", tripRow);
    describe("starting", () => starting(withMigration));
    describe("trip chat", chat);
    describe("Safe Return", () => timers(withMigration));
    if (withMigration) describe("the update", migration);
  });
}

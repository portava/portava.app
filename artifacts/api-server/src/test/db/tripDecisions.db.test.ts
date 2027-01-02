/**
 * Decisions on a trip that are repeated, come late or meet another one: ideas for free time, a problem on the way, plans
 * that others cannot see, proposals, closeout answers, changes made without a connection, Autopilot, bookings, trip
 * covers and what Compass suggests. Over HTTP through the real routes and PostgreSQL, on a copy of the database this
 * suite is given. The switches a case needs are set by it.
 *
 * `during` lets a second request finish at the moment the first one is about to send the named statement, after all that
 * it has read. Nothing waits for a clock. Real: routes, supabase-js, triggers, functions. PostgREST is postgrestSqlBridge.
 * Synthetic people; the copy is dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { toolCreateProposal } from "../../compass/CompassTools.js";
import { readOwnArrivals } from "../../domain/trips/services/TripOwnArrivals.js";
import { _setTestFetch } from "../../lib/push.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { placeVisual } from "../../lib/visuals/service.js";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = "../../migrations/4474_trip_proposal_finished_plan.sql";
const ROLLBACK = "../../../../../db/rollback/2026-12-28-4474-trip-proposal-finished-plan-rollback.sql";

type Row = Record<string, any>;
type Answer = { status: number; body: Row };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
let meeting: { at: RegExp; go: () => Promise<unknown> } | null = null, busy = 0;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const COPY = `trip_decisions_${process.pid}`;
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
async function during<A, B>(at: RegExp, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  let other: Promise<B> | undefined;
  meeting = { at, go: () => (other = second()).catch(() => {}) };
  const mine = await first();
  meeting = null;
  assert.ok(other, `the first request never sent ${at}: ${JSON.stringify(mine)}`);
  return [mine, await other];
}
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${COPY}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(COPY));
  const installed = psql(file(MIGRATION)); // twice where the database has it already
  assert.equal(installed.status, 0, installed.stderr);
  for (const flag of ["trip_operational_projections_enabled", "COMPASS_ENABLED", "reservation_import_enabled", "trip_plan_selected_participants_enabled"]) flagSet(flag, true);
  pool = new pg.Pool({ connectionString: urlOf(COPY), max: 8 });
  bridge = makeBridge(engine, { url: "https://trip-decisions.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  for (const path of ["routes/trips", "routes/trips-expansion", "routes/tripDecisions", "routes/tripReservations", "routes/compassAutopilot", "routes/compass", "routes/tripPostTrip", "routes/tripOffline", "server/trips/commandRoute", "server/trips/readRoutes/tripProjections"]) {
    app.use("/api", (await import(`../../${path}.js`)).default);
  }
  app.use((err: any, _req: any, res: any, _next: any) => res.status(599).json({ error: String(err?.stack ?? err) }));
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}
async function close(): Promise<void> {
  await settled();
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  _setTestFetch(null);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${COPY}" WITH (FORCE)`); } finally { useDatabase(null); }
}

function flagSet(flag: string, on: boolean): void {
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${flag}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=${on}`);
  invalidateFlagsCache();
}
const kernel = (on: boolean) => flagSet("trip_kernel_enabled", on);
const person = (label: string) => { const id = seedUser(label); signedIn[id] = id; exec(`UPDATE profiles SET date_of_birth='1990-01-01' WHERE id='${id}'`); return id; };
async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await realFetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Row };
}
const one = <T = Row>(sql: string) => rows<T>(sql)[0]!;
const count = (sql: string) => Number(scalar(sql));
const got = (a: unknown) => JSON.stringify((a as Answer)?.body ?? a);

function trip(members = 1) {
  const t = randomUUID(), owner = person("tdowner"), m = Array.from({ length: members }, () => person("tdmember"));
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status,start_date,end_date,timezone) VALUES('${t}','${owner}','Rome','Rome','active','2027-03-01','2027-03-10','Europe/Rome');
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${owner}','owner','accepted') ON CONFLICT DO NOTHING;
    ${m.map((x) => `INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${x}','member','accepted');`).join("\n")}
    UPDATE trips SET plan_edit_permission='all_members' WHERE id='${t}'`);
  return { t, owner, m };
}
const at = (h: number, m = 0, day = 2) => `2027-03-0${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`;
const add = (who: string, t: string, title: string, from: number, body: Row = {}) => call(who, "POST", `/trips/${t}/plan/items`, { title, startsAt: at(from), endsAt: at(from + 1), ...body });
const added = async (...args: Parameters<typeof add>): Promise<string> => { const r = await add(...args); assert.equal(r.status, 201, got(r)); return r.body.id; };
const edit = (who: string, t: string, item: string, body: Row, headers?: Record<string, string>) => call(who, "PATCH", `/trips/${t}/plan/items/${item}`, body, headers);
const plan = (item: string) => one(`SELECT status,to_char(starts_at AT TIME ZONE 'UTC','HH24:MI') AS starts,title FROM trip_plan_items WHERE id='${item}'`);
const command = (who: string, t: string, type: string, payload: Row, key: string = randomUUID()) => call(who, "POST", `/trips/${t}/commands`, { type, payload, idempotency_key: key });
const KERNEL = /trip_kernel_execute/;

// ── Ideas for free time ──────────────────────────────────────────────────────

async function idea() {
  const a = trip(2), now = Date.now(), hours = (h: number) => new Date(now + h * 3_600_000).toISOString(), p1 = randomUUID(), p2 = randomUUID();
  exec(`UPDATE trips SET start_date=current_date-1,end_date=current_date+7 WHERE id='${a.t}'; INSERT INTO places(id,name,normalized_name,latitude,longitude) VALUES('${p1}','A${p1}','a${p1}',48.8566,2.3522),('${p2}','B${p2}','b${p2}',48.8606,2.3376);
    INSERT INTO trip_stages(trip_id,place_id,stage_type,timezone,starts_at,ends_at,sequence) VALUES('${a.t}','${p1}','city','Europe/Paris','${hours(-24)}','${hours(48)}',1);
    INSERT INTO trip_commitments(trip_id,type,starts_at,required_arrival_at,place_id) VALUES('${a.t}','other','${hours(-1)}','${hours(-1)}','${p1}'),('${a.t}','other','${hours(7)}','${hours(7)}','${p2}');
    INSERT INTO trip_saved_places(trip_id,user_id,place_name,place_type,lat,lng) VALUES('${a.t}','${a.m[0]}','Quiet park','park',48.86,2.36)`);
  const listed = async (who: string): Promise<string | undefined> => (await call(who, "GET", `/trips/${a.t}/opportunities`)).body.windows?.flatMap((w: Row) => w.executable)[0]?.id;
  const id = await listed(a.m[0]!);
  assert.ok(id, "an idea is offered");
  return { ...a, id, listed, accept: (who: string) => call(who, "POST", `/trips/${a.t}/opportunities/${encodeURIComponent(id)}/accept`, {}),
    live: () => rows(`SELECT id,creator_id FROM trip_plan_items WHERE trip_id='${a.t}' AND removed_at IS NULL ORDER BY created_at`) };
}

function ideas() {
  before(() => kernel(true));
  it("an idea that was taken off the plan can be added again, and the same tap twice adds one", async () => {
    const a = await idea(), [b] = a.m as [string, string];
    const first = await a.accept(b);
    assert.deepEqual([first.status, first.body.duplicate], [201, false], got(first));
    const again = await a.accept(b);
    assert.deepEqual([again.status, again.body.duplicate, again.body.planItem.id], [200, true, first.body.planItem.id], got(again));
    assert.equal(again.body.planItem.source_id, a.id);
    assert.equal((await call(b, "DELETE", `/trips/${a.t}/plan/items/${first.body.planItem.id}`)).status, 204);
    assert.equal(await a.listed(b), a.id, "it is offered again");
    const back = await a.accept(b);
    assert.deepEqual([back.status, back.body.duplicate, a.live().length], [201, false, 1], got(back));
    assert.notEqual(back.body.planItem.id, first.body.planItem.id);
    assert.equal((await a.accept(b)).body.planItem.id, back.body.planItem.id);
    assert.equal(a.live().length, 1);
  });
  it("another member can add the idea too, or is told that it is there when they can see it", async () => {
    const a = await idea(), [b, c] = a.m as [string, string];
    const mine = await a.accept(b);
    const own = await a.accept(c); // what b added is a private place: its slot is seen, not what it is
    assert.deepEqual([own.status, own.body.duplicate], [201, false], got(own));
    assert.equal(own.body.planItem.source_id, a.id);
    assert.ok(!got(own).includes(mine.body.planItem.id));
    assert.deepEqual(a.live().map((r) => r.creator_id), [b, c]);
    assert.equal((await a.accept(c)).body.planItem.id, own.body.planItem.id);
    exec(`UPDATE trip_plan_items SET removed_at=now() WHERE id='${own.body.planItem.id}'; UPDATE trip_plan_items SET location_is_private=false WHERE id='${mine.body.planItem.id}'`);
    const seen = await a.accept(c);
    assert.deepEqual([seen.status, seen.body.duplicate, seen.body.planItem.id, a.live().length], [200, true, mine.body.planItem.id, 1], got(seen));
  });
  it("two members who add it at the same moment both get a true answer", async () => {
    const a = await idea(), [b, c] = a.m as [string, string];
    const [late, early] = await during(KERNEL, () => a.accept(b), () => a.accept(c));
    assert.deepEqual([late.status, early.status], [201, 201], `${got(late)} ${got(early)}`);
    assert.equal(a.live().length, 2);
    const d = await idea(), [e] = d.m as [string, string];
    const [slow, quick] = await during(KERNEL, () => d.accept(e), () => d.accept(e));
    assert.deepEqual([quick.status, slow.status, slow.body.planItem.id, d.live().length], [201, 200, quick.body.planItem.id, 1], got(slow));
  });
  it("an idea that was added and taken off again while it was being added is there afterwards", async () => {
    const a = await idea(), [b] = a.m as [string, string];
    const [late] = await during(KERNEL, () => a.accept(b), async () => call(b, "DELETE", `/trips/${a.t}/plan/items/${(await a.accept(b)).body.planItem.id}`));
    assert.deepEqual([late.status, a.live().map((r) => r.id)], [201, [late.body.planItem.id]], got(late));
  });
}

// ── A problem on the way ─────────────────────────────────────────────────────

function rescue() {
  before(() => kernel(true));
  const report = async (who: string, t: string, problem = "lost_crew") => { const r = await call(who, "POST", `/trips/${t}/rescue`, { problem }); assert.equal(r.status, 201, got(r)); return r.body.declared as Row; };
  const active = (t: string) => rows(`SELECT id,note FROM trip_disruptions WHERE trip_id='${t}' AND state='active' ORDER BY declared_at`);
  it("a problem that is reported again after it was solved is noted again; while it is noted, whoever reports it is told so", async () => {
    const a = trip(2), [b, c] = a.m as [string, string];
    const first = await report(b, a.t);
    assert.deepEqual([first.ok, first.duplicate, active(a.t).length], [true, false, 1]);
    for (const who of [b, c]) assert.deepEqual([(await report(who, a.t)).ok, (await report(who, a.t)).disruptionId, active(a.t).length], [true, first.disruptionId, 1]);
    assert.equal((await command(b, a.t, "RESOLVE_DISRUPTION", { disruption_id: first.disruptionId })).status, 200);
    const again = await report(b, a.t);
    assert.deepEqual([again.ok, again.duplicate, active(a.t).map((r) => r.id)], [true, false, [again.disruptionId]], JSON.stringify(again));
    assert.notEqual(again.disruptionId, first.disruptionId);
  });
  it("an emergency is not taken for somebody who lost the crew, and one from long ago does not stand for a new one", async () => {
    const a = trip(1), [b] = a.m as [string];
    await report(b, a.t, "lost_crew");
    const urgent = await report(b, a.t, "emergency");
    assert.deepEqual([urgent.ok, urgent.duplicate, active(a.t).map((r) => r.note)], [true, false, ["Somebody lost the crew", "Emergency"]]);
    exec(`UPDATE trip_disruptions SET declared_at=now()-interval '2 days' WHERE id='${urgent.disruptionId}'`);
    const today = await report(b, a.t, "emergency");
    assert.deepEqual([today.duplicate, active(a.t).length], [false, 3]);
  });
  it("two people who report their own emergency are both noted, each of them once", async () => {
    const a = trip(2), [b, c] = a.m as [string, string];
    const [first, other] = [await report(b, a.t, "emergency"), await report(c, a.t, "emergency")];
    assert.deepEqual([first.duplicate, other.ok, other.duplicate], [false, true, false], JSON.stringify(other));
    for (const [who, mine] of [[b, first], [c, other]] as const) assert.deepEqual([(await report(who, a.t, "emergency")).disruptionId], [mine.disruptionId]);
    assert.deepEqual(rows(`SELECT declared_by FROM trip_disruptions WHERE trip_id='${a.t}' ORDER BY declared_at`).map((r) => r.declared_by), [b, c]);
  });
  it("two members who report it at the same moment note it once", async () => {
    const a = trip(2), [b, c] = a.m as [string, string];
    const [late, early] = await during(KERNEL, () => report(b, a.t), () => report(c, a.t));
    assert.deepEqual([late.ok, early.ok, late.disruptionId, active(a.t).length], [true, true, early.disruptionId, 1], JSON.stringify([late, early]));
  });
}

// ── Plans that others cannot see ─────────────────────────────────────────────

function hiddenPlans() {
  const secret = { status: "confirmed", privacyScope: "private" };
  for (const on of [true, false]) {
    it(`somebody else's private plan keeps nobody from adding or moving a plan (kernel ${on ? "on" : "off"})`, async () => {
      kernel(on);
      try {
        const a = trip(2), [b, c] = a.m as [string, string];
        const doctor = await added(b, a.t, "Doctor", 10, { ...secret, endsAt: at(12) });
        const lunch = await add(c, a.t, "Lunch", 11);
        assert.equal(lunch.status, 201, got(lunch));
        assert.ok(!got(lunch).includes(doctor));
        const walk = await added(c, a.t, "Walk", 15);
        const moved = await edit(c, a.t, walk, { startsAt: at(10, 30), endsAt: at(11) });
        assert.equal(moved.status, 200, got(moved));
        assert.ok(!got(moved).includes(doctor));
      } finally { kernel(true); }
    });
  }
  it("a plan that is seen, one's own private plan and a plan shared with the person still stand in the way", async () => {
    kernel(true);
    const a = trip(2), [b, c] = a.m as [string, string];
    await added(b, a.t, "Doctor", 10, secret);
    assert.equal((await add(b, a.t, "Coffee", 10)).body.reason, "TRIP_TEMPORAL_CONFLICT", "her own");
    await added(b, a.t, "Tour", 13, { status: "confirmed", locationIsPrivate: true });
    assert.equal((await add(c, a.t, "Lunch", 13)).body.reason, "TRIP_TEMPORAL_CONFLICT", "a slot that everybody sees");
    const both = await add(c, a.t, "All day", 10, { endsAt: at(14) });
    assert.equal(both.status, 409, "one of two is seen");
    const few = await added(b, a.t, "Surprise", 16, { status: "confirmed" });
    exec(`UPDATE trip_plan_items SET privacy_scope='selected_participants' WHERE id='${few}'`);
    assert.equal((await add(c, a.t, "Tea", 16)).status, 201, "not chosen");
    exec(`UPDATE trip_plan_items SET removed_at=now() WHERE title='Tea' AND trip_id='${a.t}'; INSERT INTO trip_plan_item_audience(plan_item_id,trip_id,added_by,member_id) VALUES('${few}','${a.t}','${b}','${c}')`);
    assert.equal((await add(c, a.t, "Tea", 16)).body.reason, "TRIP_TEMPORAL_CONFLICT", "chosen");
  });
  it("a commitment beside the hidden plan, and a choice of people that cannot be read, still stand in the way", async () => {
    kernel(true);
    const a = trip(2), [b, c] = a.m as [string, string];
    await added(b, a.t, "Doctor", 10, secret);
    exec(`INSERT INTO trip_commitments(trip_id,type,starts_at,required_arrival_at) VALUES('${a.t}','other','${at(10, 30)}','${at(10, 30)}')`);
    const walk = await added(c, a.t, "Walk", 15), moved = await edit(c, a.t, walk, { startsAt: at(10), endsAt: at(11) });
    assert.deepEqual([moved.status, plan(walk).starts], [409, "15:00"], got(moved));
    const few = await added(b, a.t, "Surprise", 17, { status: "confirmed" });
    exec(`UPDATE trip_plan_items SET privacy_scope='selected_participants' WHERE id='${few}'; REVOKE SELECT ON trip_plan_item_audience FROM service_role`);
    try { assert.notEqual((await add(c, a.t, "Tea", 17)).status, 201); } finally { exec("GRANT SELECT ON trip_plan_item_audience TO service_role"); }
    assert.equal((await add(c, a.t, "Tea", 17)).status, 201, "read, and not chosen");
  });
  it("a booking is confirmed into the plan over somebody else's private plan", async () => {
    kernel(true);
    const a = trip(2), [b, c] = a.m as [string, string];
    await added(b, a.t, "Doctor", 10, secret);
    const r = await booking(c, a.t, 10), done = await r.confirm();
    assert.equal(done.status, 200, got(done));
    assert.deepEqual(r.stored(), { status: "confirmed", version: 1, items: 1 });
  });
}

// ── Bookings ─────────────────────────────────────────────────────────────────

async function booking(who: string, t: string, from: number) {
  const path = `/trips/${t}/reservations`, made = await call(who, "POST", path, { type: "activity", title: "Tour", startsAt: at(from), endsAt: at(from + 1) });
  assert.equal(made.status, 201, got(made));
  const id = made.body.reservation.id as string, first = one(`SELECT version FROM trip_reservations WHERE id='${id}'`).version;
  const reviewed = { version: first, title: "Tour", type: "activity", startsAt: at(from), endsAt: at(from + 1) };
  return { id, path: `${path}/${id}`, confirm: (addToPlan = true, over: Row = {}) => call(who, "POST", `${path}/${id}/confirm`, { addToPlan, reviewed: { ...reviewed, ...over } }),
    stored: () => one(`SELECT status,version-${first} AS version,(SELECT count(*)::int FROM trip_plan_items WHERE source_id='${id}' AND removed_at IS NULL) AS items FROM trip_reservations WHERE id='${id}'`) };
}

function bookings() {
  for (const on of [true, false]) for (const addToPlan of [true, false]) {
    it(`the same review of a booking, sent again after its reply was lost, gets the same answer (kernel ${on ? "on" : "off"}, ${addToPlan ? "with" : "without"} the plan)`, async () => {
      kernel(on);
      try {
        const a = trip(1), r = await booking(a.owner, a.t, 10);
        const first = await r.confirm(addToPlan), again = await r.confirm(addToPlan);
        assert.deepEqual([first.status, again.status], [200, 200], got(again));
        assert.deepEqual([again.body.reservation.status, again.body.reservation.id, again.body.planItem?.id], ["confirmed", r.id, first.body.planItem?.id], got(again));
        assert.deepEqual(r.stored(), { status: "confirmed", version: 1, items: addToPlan ? 1 : 0 });
        const other = await r.confirm(addToPlan, { title: "Another tour" });
        assert.equal(other.status, 409, "it is not the review that was stored");
        assert.equal((await r.confirm(addToPlan, { exact: ["startsAt"] })).status, 409, "its times were read in another way");
        if (addToPlan) {
          exec(`UPDATE trip_plan_items SET starts_at='${at(9)}' WHERE id='${first.body.planItem.id}'`);
          assert.equal((await r.confirm(addToPlan)).status, on ? 409 : 503, "its plan was moved since");
          exec(`UPDATE trip_plan_items SET starts_at='${at(10)}' WHERE id='${first.body.planItem.id}'`);
        }
        assert.equal((await r.confirm(addToPlan)).status, 200);
        exec(`UPDATE trip_reservations SET location_name='The harbour' WHERE id='${r.id}'`);
        assert.equal((await r.confirm(addToPlan)).status, 409, "somebody has changed it since");
      } finally { kernel(true); }
    });
  }
  it("a review whose plan was taken off, or whose booking was cancelled since, is not said to stand", async () => {
    kernel(true);
    const a = trip(1), r = await booking(a.owner, a.t, 10), item = (await r.confirm()).body.planItem.id;
    exec(`UPDATE trip_plan_items SET removed_at=now() WHERE id='${item}'`);
    assert.equal((await r.confirm()).status, 409);
    const s = await booking(a.owner, a.t, 14);
    await s.confirm();
    exec(`UPDATE trip_reservations SET status='cancelled',cancelled_at=now(),version=version-1 WHERE id='${s.id}'`);
    assert.equal((await s.confirm()).status, 409);
  });
  it("the same review, twice at the same moment, is stored once and both are told so", async () => {
    kernel(true);
    const a = trip(1), r = await booking(a.owner, a.t, 10);
    const [late, early] = await during(/trip_confirm_reviewed_reservation/, () => r.confirm(), () => r.confirm());
    assert.deepEqual([late.status, early.status, r.stored()], [200, 200, { status: "confirmed", version: 1, items: 1 }], got(late));
  });
}

// ── The plan ─────────────────────────────────────────────────────────────────

const chosen = (item: string) => rows(`SELECT member_id FROM trip_plan_item_audience WHERE plan_item_id='${item}'`).map((r) => r.member_id);
const peopleFail = (yes: boolean) => exec(yes ? "REVOKE INSERT ON trip_plan_item_audience FROM service_role" : "GRANT INSERT ON trip_plan_item_audience TO service_role");
/** Runs `go` with the kernel switched on or off, on a database that has the function of 4474 or does not have it yet. */
async function withPeople(on: boolean, updated: boolean, go: () => Promise<void>): Promise<void> {
  kernel(on);
  if (!updated) exec("ALTER FUNCTION trip_plan_item_audience_decided(uuid,uuid,uuid[],text) RENAME TO not_there");
  try { await go(); } finally { peopleFail(false); kernel(true); if (!updated) exec("ALTER FUNCTION not_there(uuid,uuid,uuid[],text) RENAME TO trip_plan_item_audience_decided"); }
}
async function sharedPlan() {
  const a = trip(3), [b, c, d] = a.m as [string, string, string], item = await added(b, a.t, "Surprise", 12);
  return { t: a.t, owner: a.owner, b, c, d, item, people: () => chosen(item), save: (body: Row, headers?: Record<string, string>) => edit(b, a.t, item, body, headers),
    updatedAt: () => scalar(`SELECT to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM trip_plan_items WHERE id='${item}'`) };
}

// The database reads offset-free plan times as UTC. Exercise a different API
// time zone even on CI, where both processes usually default to UTC.
function nonUtcServer(t: TestContext) {
  const previous = process.env["TZ"];
  process.env["TZ"] = "America/New_York";
  t.after(() => {
    if (previous === undefined) delete process.env["TZ"];
    else process.env["TZ"] = previous;
  });
}

function plans() {
  before(() => kernel(true));
  it("a time and 'confirmed' in one save are compared with the other confirmed plans, as the time alone is", async () => {
    const a = trip(1), dinner = await added(a.owner, a.t, "Dinner", 18, { status: "confirmed" }), walk = await added(a.owner, a.t, "Walk", 12);
    for (const extra of [{}, { status: "confirmed" }]) {
      const r = await edit(a.owner, a.t, walk, { startsAt: at(18, 15), endsAt: at(18, 45), ...extra });
      assert.deepEqual([r.status, r.body.reason, plan(walk).status], [409, "TRIP_TEMPORAL_CONFLICT", "tentative"], got(r));
    }
    const free = await edit(a.owner, a.t, walk, { startsAt: at(20), endsAt: at(21), status: "confirmed" });
    assert.deepEqual([free.status, free.body.status, plan(walk)], [200, "confirmed", { status: "confirmed", starts: "20:00", title: "Walk" }], got(free));
    const own = await edit(a.owner, a.t, dinner, { startsAt: at(18, 30), endsAt: at(19, 30), status: "confirmed" });
    assert.deepEqual([own.status, own.body.status], [200, "confirmed"], got(own));
  });
  it("confirming the same written hour works when the server and database use different zones", async (t) => {
    nonUtcServer(t);
    const a = trip(1), dayDate = "2027-03-02";
    await added(a.owner, a.t, "Dinner", 18, { dayDate, status: "confirmed" });
    const walk = await added(a.owner, a.t, "Walk", 12, { dayDate });
    exec(`UPDATE trip_plan_items SET starts_at='${at(18, 15)}',ends_at='${at(18, 45)}' WHERE id='${walk}'`);
    const r = await edit(a.owner, a.t, walk, { dayDate, startsAt: at(18, 15), endsAt: at(18, 45), status: "confirmed" });
    assert.deepEqual([r.status, plan(walk)], [200, { status: "confirmed", starts: "18:15", title: "Walk" }], got(r));
  });
  it("a save that sends the time as it stands beside 'confirmed' is not refused for it", async () => {
    const a = trip(1);
    await added(a.owner, a.t, "Dinner", 18, { status: "confirmed" });
    const walk = await added(a.owner, a.t, "Walk", 12);
    exec(`UPDATE trip_plan_items SET starts_at='${at(18, 15)}',ends_at='${at(18, 45)}' WHERE id='${walk}'`);
    const r = await edit(a.owner, a.t, walk, { title: "Evening walk", startsAt: at(18, 15), endsAt: at(18, 45), status: "confirmed" });
    assert.deepEqual([r.status, plan(walk)], [200, { status: "confirmed", starts: "18:15", title: "Evening walk" }], got(r));
    exec(`UPDATE trip_plan_items SET status='tentative' WHERE id='${walk}'`);
    const [late] = await during(KERNEL, () => edit(a.owner, a.t, walk, { startsAt: at(18, 15), endsAt: at(18, 45), status: "confirmed" }),
      async () => exec(`UPDATE trip_plan_items SET starts_at='${at(8)}',ends_at='${at(9)}',version=version+1 WHERE id='${walk}'`));
    assert.deepEqual([late.status, late.body.reason, plan(walk).starts], [409, "TRIP_TEMPORAL_CONFLICT", "08:00"], "it was moved meanwhile, so this one is a new time");
  });
  for (const on of [true, false]) {
    it(`the same edit with the same key is answered as made, not as overtaken (kernel ${on ? "on" : "off"})`, async () => {
      kernel(on);
      try {
        const a = trip(1), item = await added(a.owner, a.t, "Walk", 12), headers = { "idempotency-key": randomUUID() };
        const expectedUpdatedAt = scalar(`SELECT to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM trip_plan_items WHERE id='${item}'`);
        const send = (key = headers) => edit(a.owner, a.t, item, { title: "Long walk", expectedUpdatedAt }, key);
        const first = await send(), again = await send();
        assert.deepEqual([first.status, again.status, again.body.title], [200, 200, "Long walk"], got(again));
        assert.equal((await send({ "idempotency-key": randomUUID() })).status, 409, "another request on the old state is overtaken");
        assert.equal((await edit(a.owner, a.t, item, { title: "Short walk" })).status, 200);
        const late = await send();
        assert.deepEqual([late.status, late.body.title, plan(item).title], [200, "Short walk", "Short walk"], "it is told what is true now");
        const other = await added(a.owner, a.t, "Tea", 14);
        const wrong = await edit(a.owner, a.t, other, { title: "Cake", expectedUpdatedAt }, headers);
        assert.notEqual(wrong.status, 200, "a key belongs to one plan");
        const [m] = a.m as [string], theirs = await added(m, a.t, "Swim", 16), seen = { title: "Long swim", expectedUpdatedAt }, key = { "idempotency-key": randomUUID() };
        exec(`UPDATE trip_plan_items SET updated_at='${expectedUpdatedAt}' WHERE id='${theirs}'`);
        assert.equal((await edit(m, a.t, theirs, seen, key)).status, 200);
        if (on) assert.equal((await edit(a.owner, a.t, theirs, seen, key)).body.reason, "TRIP_PLAN_VERSION_CONFLICT", "and to one person");
      } finally { kernel(true); }
    });
  }
  for (const on of [true, false]) for (const updated of [true, false]) {
    it(`an edit that arrives again does not bring back people whom the author has taken out since (kernel ${on ? "on" : "off"}, ${updated ? "with" : "without"} 4474)`, async () => {
      kernel(on);
      if (!updated) exec("ALTER FUNCTION trip_plan_item_audience_decided(uuid,uuid,uuid[],text) RENAME TO not_there");
      try {
        const a = await sharedPlan(), { b, c, d } = a, headers = { "idempotency-key": randomUUID() }, first = (over: Row = {}) => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [c], ...over }, headers);
        const expectedUpdatedAt = a.updatedAt(), sent = await first({ expectedUpdatedAt });
        assert.deepEqual([sent.status, sent.body.selectedMemberIds, a.people()], [200, [c], [c]], got(sent));
        assert.equal((await a.save({ selectedMemberIds: [d] })).status, 200);
        for (const over of [{ expectedUpdatedAt }, {}]) {
          const again = await first(over);
          assert.deepEqual([again.status, again.body.selectedMemberIds, a.people()], [200, [d], [d]], got(again));
        }
        assert.equal((await a.save({ privacyScope: "private" })).status, 200);
        const closed = await first();
        assert.deepEqual([closed.status, closed.body.privacyScope, a.people()], [200, "private", []], got(closed));
      } finally { kernel(true); if (!updated) exec("ALTER FUNCTION not_there(uuid,uuid,uuid[],text) RENAME TO trip_plan_item_audience_decided"); }
    });
    it(`an edit whose people could not be saved can finish when it arrives again (kernel ${on ? "on" : "off"}, ${updated ? "with" : "without"} 4474)`, async () => {
      kernel(on);
      if (!updated) exec("ALTER FUNCTION trip_plan_item_audience_decided(uuid,uuid,uuid[],text) RENAME TO not_there");
      const fails = (yes: boolean) => exec(yes ? "REVOKE INSERT ON trip_plan_item_audience FROM service_role" : "GRANT INSERT ON trip_plan_item_audience TO service_role");
      try {
        const a = await sharedPlan(), { c, d } = a, headers = { "idempotency-key": randomUUID() }, expectedUpdatedAt = a.updatedAt();
        const send = () => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [c], expectedUpdatedAt }, headers);
        fails(true);
        const lost = await send();
        assert.deepEqual([lost.status, lost.body.reason, a.people()], [503, "TRIP_PLAN_AUDIENCE_NOT_SAVED", []], got(lost));
        fails(false);
        const done = await send();
        assert.deepEqual([done.status, done.body.selectedMemberIds, a.people()], [200, [c], [c]], got(done));
        assert.equal((await a.save({ selectedMemberIds: [d] })).status, 200);
        assert.deepEqual([(await send()).body.selectedMemberIds, a.people()], [[d], [d]]);
      } finally { fails(false); kernel(true); if (!updated) exec("ALTER FUNCTION not_there(uuid,uuid,uuid[],text) RENAME TO trip_plan_item_audience_decided"); }
    });
  }
  it("people who are chosen while an older choice is being saved stay chosen, and somebody who left and came back is not", async () => {
    kernel(true);
    const a = await sharedPlan(), { c, d } = a, headers = { "idempotency-key": randomUUID() };
    const send = () => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [c] }, headers);
    const [slow, quick] = await during(/trip_plan_item_audience_decided/, send, () => a.save({ selectedMemberIds: [d] }));
    assert.deepEqual([quick.status, slow.status, slow.body.selectedMemberIds, a.people()], [200, 200, [d], [d]], got(slow));
    const f = await sharedPlan(), [older, newer] = [f.c, f.d].map((who) => { const key = { "idempotency-key": randomUUID() }; return () => f.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [who] }, key); }) as [typeof send, typeof send];
    exec("REVOKE INSERT ON trip_plan_item_audience FROM service_role");
    try { assert.deepEqual([(await older()).status, (await newer()).status], [503, 503]); } finally { exec("GRANT INSERT ON trip_plan_item_audience TO service_role"); }
    assert.deepEqual([(await older()).status, (await newer()).status, f.people()], [200, 200, [f.d]], "in the order in which they were chosen, not in the one in which they were saved");
    const e = await sharedPlan(), keyed = { "idempotency-key": randomUUID() }, sent = () => e.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [e.c] }, keyed);
    assert.equal((await sent()).status, 200);
    exec(`DELETE FROM trip_members WHERE trip_id='${e.t}' AND user_id='${e.c}'; INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${e.t}','${e.c}','member','accepted')`);
    const back = await sent();
    assert.deepEqual([back.status, back.body.reason, e.people()], [503, "TRIP_PLAN_AUDIENCE_NOT_SAVED", []], got(back));
  });
  it("a new plan that arrives again does not bring back people whom the author has taken out since", async () => {
    kernel(true);
    const a = trip(3), [b, c, d] = a.m as [string, string, string], headers = { "idempotency-key": randomUUID() };
    const send = () => call(b, "POST", `/trips/${a.t}/plan/items`, { title: "Party", startsAt: at(19), endsAt: at(20), privacyScope: "selected_participants", selectedMemberIds: [c] }, headers);
    const first = await send();
    assert.deepEqual([first.status, first.body.selectedMemberIds], [201, [c]], got(first));
    assert.equal((await edit(b, a.t, first.body.id, { selectedMemberIds: [d] })).status, 200);
    const again = await send();
    assert.deepEqual([again.status, again.body.id, again.body.selectedMemberIds, chosen(first.body.id)], [201, first.body.id, [d], [d]], got(again));
  });
  for (const on of [true, false]) for (const updated of [true, false]) {
    it(`an edit that arrives again brings nobody back when nobody of the newer choice is left (kernel ${on ? "on" : "off"}, ${updated ? "with" : "without"} 4474)`, () => withPeople(on, updated, async () => {
      const choose = async () => {
        const a = await sharedPlan(), headers = { "idempotency-key": randomUUID() }, send = () => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [a.c] }, headers);
        const first = await send();
        assert.deepEqual([first.status, first.body.selectedMemberIds, first.body.settled, a.people()], [200, [a.c], undefined, [a.c]], got(first));
        return { ...a, send };
      };
      const left = await choose();
      assert.equal((await left.save({ selectedMemberIds: [left.d] })).status, 200);
      exec(`DELETE FROM trip_members WHERE trip_id='${left.t}' AND user_id='${left.d}'`);
      const lost = await choose();
      assert.equal((await lost.save({ privacyScope: "private" })).status, 200);
      peopleFail(true);
      assert.equal((await lost.save({ privacyScope: "selected_participants", selectedMemberIds: [lost.d] })).status, 503);
      peopleFail(false);
      for (const a of [left, lost]) {
        const again = await a.send();
        assert.deepEqual([again.status, again.body.selectedMemberIds, again.body.settled, a.people()], [200, [], undefined, []], got(again));
      }
    }));
  }
  for (const on of [true, false]) it(`an edit whose own people were never saved does not finish after a newer choice was saved (kernel ${on ? "on" : "off"})`, () => withPeople(on, true, async () => {
    const a = await sharedPlan(), choice = (who: string) => { const headers = { "idempotency-key": randomUUID() }; return () => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [who] }, headers); };
    const older = choice(a.c), newer = choice(a.d);
    peopleFail(true);
    assert.equal((await older()).status, 503);
    peopleFail(false);
    assert.deepEqual([(await newer()).status, a.people()], [200, [a.d]]);
    exec(`DELETE FROM trip_members WHERE trip_id='${a.t}' AND user_id='${a.d}'`);
    const again = await older();
    assert.deepEqual([again.status, a.people()], [200, []], got(again));
    const log = await call(a.owner, "GET", `/trips/${a.t}/activity`);
    assert.equal(log.status, 200, got(log));
    assert.doesNotMatch(got(log), /settled/, "the owner of the trip is not told that people were chosen");
  }));
  it("an edit that leaves no trace in the activity log still saves its people (kernel off)", () => withPeople(false, true, async () => {
    const a = await sharedPlan();
    exec("REVOKE INSERT ON trip_activity_log FROM service_role");
    try {
      const r = await a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [a.c] }, { "idempotency-key": randomUUID() });
      assert.deepEqual([r.status, a.people()], [200, [a.c]], got(r));
    } finally { exec("GRANT INSERT ON trip_activity_log TO service_role"); }
  }));
  for (const updated of [true, false]) it(`a new plan that arrives again brings nobody back when nobody of the newer choice is left (${updated ? "with" : "without"} 4474)`, () => withPeople(true, updated, async () => {
    const a = trip(3), [b, c, d] = a.m as [string, string, string], headers = { "idempotency-key": randomUUID() };
    const send = () => call(b, "POST", `/trips/${a.t}/plan/items`, { title: "Party", startsAt: at(19), endsAt: at(20), privacyScope: "selected_participants", selectedMemberIds: [c] }, headers);
    const first = await send(), item = first.body.id;
    assert.deepEqual([first.status, chosen(item), (await edit(b, a.t, item, { selectedMemberIds: [d] })).status], [201, [c], 200], got(first));
    exec(`DELETE FROM trip_members WHERE trip_id='${a.t}' AND user_id='${d}'`);
    const again = await send();
    assert.deepEqual([again.status, again.body.id, again.body.selectedMemberIds, again.body.settled, chosen(item)], [201, item, [], undefined, []], got(again));
  }));
  it("saving the chosen people waits for another command of the trip before it takes the plan, and none of the two is broken off", async () => {
    kernel(true);
    const a = await sharedPlan(), key = randomUUID();
    assert.equal((await a.save({ privacyScope: "selected_participants", selectedMemberIds: [a.c] }, { "idempotency-key": key })).status, 200);
    exec(`DELETE FROM trip_plan_item_audience WHERE plan_item_id='${a.item}'; UPDATE trip_command_receipts SET result_json=result_json-'settled' WHERE trip_id='${a.t}'`);
    const other = await pool.connect(), mine = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT FROM trips WHERE id=$1 FOR UPDATE", [a.t]); // as the kernel does first
      const pid = (await mine.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const saved = mine.query("SELECT trip_plan_item_audience_decided($1,$2,$3,$4) AS v", [a.item, a.b, [a.c], key]).then((r) => r.rows[0].v, (e) => e.code);
      while (scalar(`SELECT count(*) FROM pg_locks WHERE pid=${pid} AND NOT granted`) === "0") await new Promise((ok) => setTimeout(ok, 5));
      const plan = await other.query("SELECT FROM trip_plan_items WHERE id=$1 FOR UPDATE", [a.item]).then(() => "locked", (e) => e.code);
      await other.query(plan === "locked" ? "COMMIT" : "ROLLBACK");
      assert.deepEqual([plan, await saved, a.people()], ["locked", "saved", [a.c]]);
    } finally { other.release(); mine.release(); }
  });
  it("somebody whose people cannot be saved with this request any more is not told to try it again", async () => {
    kernel(true);
    const a = await sharedPlan(), send = (headers = { "idempotency-key": randomUUID() }) => () => a.save({ title: "Party", privacyScope: "selected_participants", selectedMemberIds: [a.c] }, headers), first = send();
    peopleFail(true);
    try { assert.match((await first()).body.message, /please try again/); } finally { peopleFail(false); }
    exec(`UPDATE trip_members SET updated_at=clock_timestamp() WHERE trip_id='${a.t}' AND user_id='${a.c}'`);
    const again = await first();
    assert.deepEqual([again.status, again.body.reason, a.people()], [503, "TRIP_PLAN_AUDIENCE_NOT_SAVED", []], got(again));
    assert.match(again.body.message, /choose them again/);
    assert.doesNotMatch(again.body.message, /try again/);
    assert.deepEqual([(await send()()).status, a.people()], [200, [a.c]], "chosen again, it is saved");
  });
  for (const on of [true, false]) it(`an edit that arrives again after a newer change says so, and one that stands does not (kernel ${on ? "on" : "off"})`, async (t) => {
    nonUtcServer(t);
    kernel(on);
    try {
      const a = trip(1), [m] = a.m as [string], item = await added(m, a.t, "Walk", 12), headers = { "idempotency-key": randomUUID() };
      const send = () => edit(m, a.t, item, { title: "Long walk", dayDate: "2027-03-02", startsAt: at(13), endsAt: at(14) }, headers);
      const first = await send(), again = await send();
      assert.deepEqual([first.status, first.body.changedSince, again.status, again.body.changedSince], [200, undefined, 200, undefined], got(again));
      assert.equal((await edit(a.owner, a.t, item, { notes: "Bring water" })).status, 200);
      assert.equal((await send()).body.changedSince, undefined, "something else of the plan was changed");
      assert.equal((await edit(a.owner, a.t, item, { title: "Short walk" })).status, 200);
      const late = await send();
      assert.deepEqual([late.status, late.body.title, late.body.changedSince, plan(item).title], [200, "Short walk", true, "Short walk"], got(late));
      assert.equal((await edit(a.owner, a.t, item, { title: "Long walk", startsAt: at(13, 15) })).status, 200);
      const moved = await send();
      assert.deepEqual([moved.status, moved.body.changedSince, plan(item).starts], [200, true, "13:15"], got(moved));
    } finally { kernel(true); }
  });
  it("somebody who arrived at a plan that was given a new time has still arrived", async () => {
    const a = trip(1), [b] = a.m as [string], ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const item = await added(a.owner, a.t, "Dinner", 18, { status: "confirmed" }), g = randomUUID();
    exec(`INSERT INTO plan_geofences(id,trip_id,plan_item_id,check_in_window_start) VALUES('${g}','${a.t}','${item}','${ago(120)}');
      INSERT INTO plan_checkins(plan_geofence_id,geofence_id,trip_id,user_id,status,checked_in_at,updated_at) VALUES('${g}','${g}','${a.t}','${b}','arrived','${ago(5)}','${ago(5)}')`);
    const arrived = async () => [...(await readOwnArrivals(bridge.client, a.t, [b], Date.now()))!.keys()];
    exec(`UPDATE trip_plan_items SET starts_at='${ago(60)}',ends_at='${ago(-60)}' WHERE id='${item}'`);
    assert.deepEqual(await arrived(), [b]);
    exec(`UPDATE trip_plan_items SET status='moved',starts_at='${ago(10)}' WHERE id='${item}'`);
    assert.deepEqual(await arrived(), [b]);
    exec(`UPDATE trip_plan_items SET status='done' WHERE id='${item}'`);
    assert.deepEqual(await arrived(), []);
  });
}

// ── Proposals ────────────────────────────────────────────────────────────────

function proposals() {
  before(() => kernel(true));
  const propose = async (who: string, t: string, type: string, payload: Row) => { const r = await command(who, t, "CREATE_PROPOSAL", { proposal_type: type, payload_json: payload, decision_rule: "anyone" }); assert.equal(r.status, 200, got(r)); return r.body.result.id as string; };
  const state = (id: string) => scalar(`SELECT status FROM trip_proposals WHERE id='${id}'`);
  it("an older proposal does not cancel or move a plan that is over, and stays open", async () => {
    const a = trip(1), [b] = a.m as [string];
    for (const [type, status, change] of [["cancel_plan", "done", {}], ["cancel_plan", "skipped", {}], ["move_plan", "cancelled", { starts_at: at(14), ends_at: at(15) }], ["move_plan", "done", { starts_at: at(14), ends_at: at(15) }]] as Array<[string, string, Row]>) {
      const item = await added(a.owner, a.t, "Dinner", 10), id = await propose(b, a.t, type, { plan_id: item, ...change });
      exec(`UPDATE trip_plan_items SET status='${status}' WHERE id='${item}'`);
      const r = await command(a.owner, a.t, "ACCEPT_PROPOSAL", { proposal_id: id });
      assert.deepEqual([r.status, r.body.reason, plan(item), state(id)], [409, "TRIP_PLAN_INVALID_TRANSITION", { status, starts: "10:00", title: "Dinner" }, "pending"], `${type} ${status}: ${got(r)}`);
      assert.equal((await command(a.owner, a.t, "REJECT_PROPOSAL", { proposal_id: id })).status, 200, "it can still be put away");
    }
  });
  it("proposals about a plan that is not over work as before, and one to cancel what is cancelled is accepted without a second change", async () => {
    const a = trip(1), [b] = a.m as [string];
    const item = await added(a.owner, a.t, "Dinner", 10);
    const move = await propose(b, a.t, "move_plan", { plan_id: item, starts_at: at(14), ends_at: at(15) });
    assert.equal((await command(a.owner, a.t, "ACCEPT_PROPOSAL", { proposal_id: move })).body.result.applied.effect, "plan_moved");
    assert.deepEqual(plan(item), { status: "tentative", starts: "14:00", title: "Dinner" });
    const [first, second] = [await propose(b, a.t, "cancel_plan", { plan_id: item }), await propose(b, a.t, "cancel_plan", { plan_id: item })];
    assert.equal((await command(a.owner, a.t, "ACCEPT_PROPOSAL", { proposal_id: first })).body.result.applied.effect, "plan_cancelled");
    const version = scalar(`SELECT version FROM trip_plan_items WHERE id='${item}'`);
    const r = await command(a.owner, a.t, "ACCEPT_PROPOSAL", { proposal_id: second });
    assert.deepEqual([r.status, state(second), plan(item).status, scalar(`SELECT version FROM trip_plan_items WHERE id='${item}'`)], [200, "accepted", "cancelled", version], got(r));
  });
  it("Compass proposes every change it is asked for once, and says what became of it", async () => {
    const a = trip(1), [b] = a.m as [string];
    const title = "Dinner with the whole crew at the restaurant near the river that Anna found yesterday";
    const ask = async (starts_at: string, over: Row = {}) => await toolCreateProposal(bridge.client as any, b, { tripId: a.t, proposalType: "add_plan", change: { plan: { title, starts_at } }, ...over }) as Row;
    const first = await ask(at(18)), other = await ask(at(20));
    assert.notEqual(first.proposal.id, other.proposal.id);
    assert.equal(count(`SELECT count(*) FROM trip_proposals WHERE trip_id='${a.t}'`), 2);
    const again = await ask(at(18));
    assert.deepEqual([again.proposal.id, again.proposal.status, again.proposal.duplicate], [first.proposal.id, "pending", true]);
    assert.match(again.info, /already/i);
    assert.notEqual((await ask(at(18), { decisionRule: "unanimous" })).proposal.id, first.proposal.id, "another rule is another proposal");
    assert.equal((await command(a.owner, a.t, "REJECT_PROPOSAL", { proposal_id: first.proposal.id })).status, 200);
    const back = await ask(at(18));
    assert.equal(state(back.proposal.id), "pending");
    assert.notEqual(back.proposal.id, first.proposal.id);
    assert.equal((await ask(at(18))).proposal.id, back.proposal.id, "the same call within one turn");
    assert.equal(count(`SELECT count(*) FROM trip_proposals WHERE trip_id='${a.t}'`), 4);
  });
  it("Compass does not propose what nobody can answer any more, and proposes anew what has run out", async () => {
    const a = trip(1), [b] = a.m as [string], stored = () => count(`SELECT count(*) FROM trip_proposals WHERE trip_id='${a.t}'`);
    const ask = async (expiresAt: string) => await toolCreateProposal(bridge.client as any, b, { tripId: a.t, proposalType: "add_plan", change: { plan: { title: "Dinner", starts_at: at(18) } }, expiresAt }) as Row;
    for (const _ of [1, 2]) {
      const late = await ask(new Date(Date.now() - 60_000).toISOString());
      assert.deepEqual([late.proposal, stored()], [null, 0], JSON.stringify(late));
      assert.match(late.info, /nothing was proposed/);
    }
    const until = new Date(Date.now() + 3_600_000).toISOString(), first = await ask(until);
    assert.deepEqual([(await ask(until)).proposal.id, stored()], [first.proposal.id, 1]);
    exec(`UPDATE trip_proposals SET expires_at=now()-interval '1 minute' WHERE id='${first.proposal.id}'`);
    const anew = await ask(until);
    assert.deepEqual([anew.proposal.status, anew.proposal.id !== first.proposal.id, stored()], ["pending", true, 2]);
  });
}

// ── After the trip ───────────────────────────────────────────────────────────

function closeout() {
  before(() => kernel(true));
  const setup = () => {
    const a = trip(2), item = randomUUID();
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,status,day_date,location_is_private) VALUES('${item}','${a.t}','${a.owner}','Museum','tentative','2026-12-01',false)`);
    return { ...a, answer: (who: string, answer: string, idempotencyKey?: string) => call(who, "POST", `/trips/${a.t}/closeout/answers`, { planId: item, answer, ...(idempotencyKey ? { idempotencyKey } : {}) }),
      stored: (who: string) => rows(`SELECT outcome_type FROM trip_outcomes WHERE plan_id='${item}' AND evidence_json->>'answered_by'='${who}' ORDER BY created_at`).map((r) => r.outcome_type) };
  };
  it("every member can give the same answer, and an answer that is corrected back is stored", async () => {
    const a = setup(), [b, c] = a.m as [string, string];
    for (const word of ["completed", "completed", "skipped", "completed"]) assert.equal((await a.answer(b, word)).status, 201, word);
    assert.deepEqual(a.stored(b), ["completed", "skipped", "completed"], "the same answer again adds nothing");
    const other = await a.answer(c, "completed");
    assert.deepEqual([other.status, other.body.kernel.duplicate, a.stored(c)], [201, false, ["completed"]], got(other));
  });
  it("the same tap sent again stores one answer, with the key of the app and without one, also at the same moment", async () => {
    const a = setup(), [b, c] = a.m as [string, string], key = randomUUID();
    for (const wanted of [false, true]) assert.equal((await a.answer(b, "completed", key)).body.kernel.duplicate, wanted);
    assert.deepEqual(a.stored(b), ["completed"]);
    const [late, early] = await during(KERNEL, () => a.answer(c, "skipped"), () => a.answer(c, "skipped"));
    assert.deepEqual([late.status, early.status, late.body.outcome.id, a.stored(c)], [201, 201, early.body.outcome.id, ["skipped"]], got(late));
  });
  it("an older tap that is sent again after a newer answer is told the newer one", async () => {
    const a = setup(), [b] = a.m as [string, string], [phone, tablet] = [randomUUID(), randomUUID()];
    assert.equal((await a.answer(b, "completed", phone)).body.answer, "completed");
    const newer = await a.answer(b, "skipped", tablet), old = await a.answer(b, "completed", phone);
    assert.deepEqual([old.status, old.body.answer, old.body.outcome.id, old.body.kernel.duplicate, a.stored(b)], [201, "skipped", newer.body.outcome.id, true, ["completed", "skipped"]], got(old));
    assert.deepEqual([(await a.answer(b, "completed", randomUUID())).body.answer, a.stored(b)], ["completed", ["completed", "skipped", "completed"]], "a new tap counts");
  });
}

// ── Without a connection ─────────────────────────────────────────────────────

function offline() {
  before(() => kernel(true));
  const setup = async () => {
    const a = trip(1), first = await added(a.owner, a.t, "Museum", 10), second = await added(a.owner, a.t, "Lunch", 12);
    const base = count(`SELECT version FROM trips WHERE id='${a.t}'`), saved: Row[] = [first, second].map((item_id, i) => {
      const operationId = randomUUID();
      return { operationId, tripId: a.t, expectedTripVersion: base, type: "COMPLETE_ACTIVITY", payload: { item_id, patch: { status: "done" } }, clientOccurredAt: new Date(Date.now() - (60 - i) * 1000).toISOString(), idempotencyKey: `offline:${operationId}` };
    });
    return { ...a, first, second, saved, send: (operations: Row[]) => call(a.owner, "POST", `/trips/${a.t}/operations`, { operations }) };
  };
  it("two plans that were marked done on the same saved copy are both done, also when the first reply was lost", async () => {
    const a = await setup(), r = await a.send(a.saved);
    assert.deepEqual([r.status, r.body.counts.replayed, r.body.counts.conflicted, plan(a.first).status, plan(a.second).status], [200, 2, 0, "done", "done"], got(r));
    const again = await a.send(a.saved);
    assert.deepEqual([again.body.counts.replayed, again.body.counts.duplicates], [2, 2], got(again));
    const b = await setup();
    await b.send(b.saved.slice(0, 1));
    const rest = await b.send(b.saved);
    assert.deepEqual([rest.body.counts.replayed, plan(b.second).status], [2, "done"], got(rest));
  });
  it("a change of somebody else in between is still a conflict", async () => {
    const a = await setup();
    await a.send(a.saved.slice(0, 1));
    await added(a.owner, a.t, "Tea", 15);
    const r = await a.send(a.saved);
    assert.deepEqual([r.body.counts.duplicates, r.body.counts.conflicted, plan(a.second).status], [1, 1, "tentative"], got(r));
    const b = await setup();
    const [met] = await during(KERNEL, () => b.send(b.saved), () => add(b.owner, b.t, "Tea", 15));
    assert.deepEqual([met.body.counts.replayed, plan(b.first).status, plan(b.second).status], [0, "tentative", "tentative"], got(met));
  });
}

// ── Autopilot ────────────────────────────────────────────────────────────────

function autopilot() {
  before(() => kernel(true));
  const setup = (changes: (item: string) => Row = (itemId) => ({ itemId, title: "Museum", before: { startsAt: at(10), endsAt: at(11) }, after: { startsAt: at(14), endsAt: at(15) } })) => {
    const a = trip(1), item = randomUUID(), id = randomUUID();
    exec(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,category,status,source_type,day_date,starts_at,ends_at,lock_type,location_is_private) VALUES('${item}','${a.t}','${a.owner}','Museum','activity','tentative','manual','2027-03-02','${at(10)}','${at(11)}','flexible',false);
      INSERT INTO trip_autopilot_settings(trip_id,user_id,enabled,allow_move_flexible,allow_move_optional) VALUES('${a.t}','${a.owner}',true,true,true);
      INSERT INTO trip_autopilot_proposals(id,trip_id,user_id,issue_type,reason,changes,dedupe_key) VALUES('${id}','${a.t}','${a.owner}','manual','Later','${JSON.stringify([changes(item)])}','td:${id}')`);
    return { ...a, item, confirm: () => call(a.owner, "POST", `/autopilot/proposals/${id}/confirm`), move: (h: number) => edit(a.owner, a.t, item, { startsAt: at(h), endsAt: at(h + 1) }) };
  };
  it("a plan that was given another time since is left there and named, also when that comes in between", async () => {
    const a = setup();
    assert.equal((await a.move(19)).status, 200);
    const old = await a.confirm();
    assert.deepEqual([old.status, old.body.applied, old.body.blocked.length, plan(a.item).starts], [200, 0, 1, "19:00"], got(old));
    assert.match(old.body.blocked[0], /^Museum: /);
    assert.doesNotMatch(old.body.blocked[0], /TRIP_/);
    const b = setup();
    const [late, moved] = await during(KERNEL, () => b.confirm(), () => b.move(19));
    assert.deepEqual([moved.status, late.body.applied, late.body.blocked.length, plan(b.item).starts], [200, 0, 1, "19:00"], got(late));
    assert.doesNotMatch(late.body.blocked[0], /TRIP_/);
  });
  it("a plan that is over is not moved", async () => {
    for (const status of ["done", "skipped"]) {
      const a = setup();
      exec(`UPDATE trip_plan_items SET status='${status}' WHERE id='${a.item}'`);
      const r = await a.confirm();
      assert.deepEqual([r.body.applied, r.body.blocked.length, plan(a.item)], [0, 1, { status, starts: "10:00", title: "Museum" }], got(r));
    }
  });
  it("a plan as it was is moved, however its time was written down, and a status that has changed since is left", async () => {
    const a = setup((itemId) => ({ itemId, title: "Museum", before: { startsAt: "2027-03-02T10:00:00+00:00", endsAt: "2027-03-02T12:00:00+01:00" }, after: { startsAt: at(14), endsAt: at(15) } }));
    const r = await a.confirm();
    assert.deepEqual([r.body.applied, r.body.blocked, plan(a.item).starts], [1, [], "14:00"], got(r));
    const b = setup((itemId) => ({ itemId, title: "Museum", before: { status: "tentative" }, after: { status: "cancelled" } }));
    exec(`UPDATE trip_plan_items SET status='confirmed' WHERE id='${b.item}'`);
    assert.deepEqual([(await b.confirm()).body.applied, plan(b.item).status], [0, "confirmed"]);
    const c = setup();
    exec(`UPDATE trip_plan_items SET ends_at='${at(13)}' WHERE id='${c.item}'`);
    assert.deepEqual([(await c.confirm()).body.applied, plan(c.item).starts], [0, "10:00"], "it was made longer");
  });
  it("a confirmation that comes again after its change was made is told that it was made", async () => {
    const a = setup(), first = await a.confirm();
    assert.deepEqual([first.body.applied, plan(a.item).starts], [1, "14:00"], got(first));
    exec(`UPDATE trip_autopilot_proposals SET status='pending',resolved_at=NULL WHERE trip_id='${a.t}'`); // that it was answered could not be stored
    const again = await a.confirm();
    assert.deepEqual([again.status, again.body.applied, again.body.blocked, plan(a.item).starts], [200, 1, [], "14:00"], got(again));
  });
}

// ── The cover of a trip ──────────────────────────────────────────────────────

function covers() {
  for (const on of [true, false]) for (const chosen of [false, true]) {
    it(`a picture reaches the trip although a plan is added at that moment (kernel ${on ? "on" : "off"}, ${chosen ? "chosen" : "automatic"})`, async () => {
      kernel(on);
      try {
        const a = trip(1), job = { id: randomUUID(), entity_type: "trip", entity_id: a.t, owner_user_id: a.owner, purpose: "cover", style: "x", provider: "p" };
        const put = () => placeVisual(bridge.client, job, { url: "https://pictures.invalid/a.png", source: "generic_ai_illustration" as any, actorId: a.owner, ...(chosen ? { chosenAt: new Date().toISOString() } : { startedAt: new Date().toISOString() }) });
        const write = on ? KERNEL : /UPDATE public\."trips"[\s\S]*cover_url/;
        const [r, other] = await during(write, put, () => add(a.owner, a.t, "Lunch", 11));
        assert.deepEqual([other.status, r, scalar(`SELECT cover_url FROM trips WHERE id='${a.t}'`)], [201, "placed", "https://pictures.invalid/a.png"]);
        exec(`UPDATE trips SET cover_url=NULL WHERE id='${a.t}'`);
        const b = trip(1), mine = { ...job, id: randomUUID(), entity_id: b.t, owner_user_id: b.owner };
        const [late] = await during(write, () => placeVisual(bridge.client, mine, { url: "https://pictures.invalid/b.png", source: "generic_ai_illustration" as any, actorId: b.owner, startedAt: new Date().toISOString() }),
          async () => exec(`UPDATE trips SET cover_url='https://pictures.invalid/own.png',version=version+1 WHERE id='${b.t}'`));
        assert.deepEqual([late, scalar(`SELECT cover_url FROM trips WHERE id='${b.t}'`)], ["kept", "https://pictures.invalid/own.png"], "a cover that somebody chose meanwhile stays");
      } finally { kernel(true); }
    });
  }
}

// ── What Compass suggests ────────────────────────────────────────────────────

function suggestions() {
  const setup = () => {
    const a = trip(1), [b] = a.m as [string], conversation = randomUUID(), id = randomUUID();
    exec(`INSERT INTO compass_conversations(id,user_id) VALUES('${conversation}','${b}');
      INSERT INTO compass_conversation_messages(conversation_id,role,content,payload) VALUES('${conversation}','assistant','Shall I add it?','${JSON.stringify({ pendingProposals: [{ proposalId: id, tripId: a.t, tripTitle: "Rome", placeId: null, title: "Gelato", category: "activity", dayDate: "2027-03-02", status: "pending_confirmation" }] })}')`);
    return { ...a, b, say: (word: string) => call(b, "POST", `/compass/proposals/${id}/${word}`, { conversationId: conversation }),
      age: () => exec(`UPDATE compass_conversation_messages SET created_at=now()-interval '61 seconds' WHERE conversation_id='${conversation}' AND payload ? 'resolvedProposals'`),
      items: () => count(`SELECT count(*) FROM trip_plan_items WHERE source_id='${id}' AND removed_at IS NULL`),
      said: () => rows(`SELECT content,payload->'proposalOutcome'->>'status' AS status FROM compass_conversation_messages WHERE conversation_id='${conversation}' AND payload ? 'resolvedProposals' ORDER BY created_at`) };
  };
  for (const on of [true, false]) {
    const write = on ? KERNEL : /INSERT INTO public\."trip_plan_items"/;
    it(`one answer to a suggestion counts, and the other device is told what happened (kernel ${on ? "on" : "off"})`, async () => {
      kernel(on);
      try {
        const a = setup(), [confirm, decline] = await during(write, () => a.say("confirm"), () => a.say("decline"));
        assert.deepEqual([confirm.status, decline.status, a.items()], [201, 409, 1], `${got(confirm)} ${got(decline)}`);
        assert.deepEqual(a.said(), [{ content: 'Added "Gelato" to your trip.', status: "confirmed" }]);
        const b = setup(), [late, no] = await during(/INSERT INTO public\."compass_conversation_messages"/, () => b.say("confirm"), () => b.say("decline"));
        assert.deepEqual([no.status, late.status, b.items(), b.said().map((s) => s.status)], [200, 409, 0, ["declined"]], `${got(late)} ${got(no)}`);
      } finally { kernel(true); }
    });
    it(`the same answer again is the same answer, with one plan and one line (kernel ${on ? "on" : "off"})`, async () => {
      kernel(on);
      try {
        const a = setup(), [slow, quick] = await during(write, () => a.say("confirm"), () => a.say("confirm")), again = await a.say("confirm");
        assert.deepEqual([slow.body.status, quick.body.status, again.body.status, a.items()], ["confirmed", "confirmed", "confirmed", 1], `${got(slow)} ${got(quick)} ${got(again)}`);
        assert.equal(again.body.item.id, quick.body.item.id);
        assert.equal(slow.body.item.id, quick.body.item.id);
        assert.equal(a.said().length, 1);
        assert.equal((await a.say("decline")).status, 409);
        const b = setup();
        for (const _ of [1, 2]) assert.deepEqual([(await b.say("decline")).status, b.said().length], [200, 1]);
        assert.deepEqual([(await b.say("confirm")).status, b.items()], [409, 0]);
      } finally { kernel(true); }
    });
  }
  it("a confirmation that was cut off can be declined after a while, and one that comes to its end after that takes its plan back", async () => {
    kernel(true);
    const lost = () => { bridge.faults.push(({ target }) => { if (target !== "rpc/trip_kernel_execute") return null; bridge.faults.length = 0; return { status: 503, body: { message: "upstream request timeout" } }; }); };
    const a = setup();
    lost();
    const cut = await a.say("confirm");
    assert.deepEqual([cut.status, a.items(), a.said().map((s) => s.status)], [500, 0, ["confirming"]], got(cut));
    assert.equal((await a.say("decline")).status, 409, "it may be under way");
    a.age();
    assert.equal((await a.say("decline")).status, 200);
    assert.deepEqual([(await a.say("confirm")).status, a.items(), a.said().map((s) => s.status)], [409, 0, ["declined"]]);
    const b = setup(), [slow, no] = await during(KERNEL, () => b.say("confirm"), async () => { b.age(); return b.say("decline"); });
    assert.deepEqual([no.status, slow.status, b.items(), b.said()], [200, 409, 0, [{ content: "Okay — I won't add that to your trip.", status: "declined" }]], `${got(slow)} ${got(no)}`);
    const c = setup();
    lost();
    await c.say("confirm");
    assert.deepEqual([(await c.say("confirm")).status, c.items(), c.said().map((s) => s.status)], [201, 1, ["confirmed"]], "or it is confirmed once more");
  });
  it("a repeated confirmation does not show a plan that the person may not see any more", async () => {
    kernel(true);
    const a = setup(), first = await a.say("confirm");
    assert.equal(first.status, 201);
    exec(`UPDATE trip_plan_items SET creator_id='${a.owner}',title='Quiet dinner',privacy_scope='private',location_is_private=true WHERE id='${first.body.item.id}'`);
    const again = await a.say("confirm");
    assert.equal(again.status, 409);
    assert.doesNotMatch(got(again), /Quiet dinner/);
  });
  it("a suggestion that could not be carried out can be answered again", async () => {
    kernel(true);
    const a = setup();
    exec(`UPDATE compass_conversation_messages SET payload=jsonb_set(payload,'{pendingProposals,0,dayDate}','"not a day"') WHERE payload->'pendingProposals'->0->>'tripId'='${a.t}'`);
    assert.notEqual((await a.say("confirm")).status, 201);
    assert.deepEqual(a.said(), [], "nothing is said to be added");
    exec(`UPDATE compass_conversation_messages SET payload=jsonb_set(payload,'{pendingProposals,0,dayDate}','"2027-03-02"') WHERE payload->'pendingProposals'->0->>'tripId'='${a.t}'`);
    assert.deepEqual([(await a.say("confirm")).status, a.items()], [201, 1]);
  });
}

// ── The update of the database ───────────────────────────────────────────────

function update() {
  const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); };
  const text = () => scalar("SELECT string_agg(md5(prosrc),' ' ORDER BY proname) FROM pg_proc WHERE proname IN ('trip_kernel_execute','trip_plan_item_audience_decided')");
  const rights = () => scalar("SELECT string_agg(proacl::text,' ' ORDER BY proname) FROM pg_proc WHERE proname IN ('trip_kernel_execute','trip_plan_item_audience_decided')");
  it("applies twice, is taken back exactly and applies again, and keeps the rows and the rights", () => {
    run(file(MIGRATION));
    const people = () => scalar("SELECT md5(string_agg(a::text,' ' ORDER BY a::text)) FROM trip_plan_item_audience a"), stored = people();
    assert.ok(stored, "there are people from the cases before");
    const after4474 = text(), proposals = scalar("SELECT count(*) FROM trip_proposals"), before4474 = rights();
    run(file(MIGRATION));
    assert.equal(text(), after4474);
    run(file(ROLLBACK));
    const without = text();
    assert.notEqual(without, after4474);
    run(file(ROLLBACK));
    assert.deepEqual([text(), people()], [without, stored]);
    run(file(MIGRATION));
    assert.deepEqual([text(), scalar("SELECT count(*) FROM trip_proposals"), rights()], [after4474, proposals, before4474]);
    for (const role of ["anon", "authenticated"]) assert.equal(scalar(`SELECT has_function_privilege('${role}','trip_plan_item_audience_decided(uuid,uuid,uuid[],text)','EXECUTE')`), "f");
  });
  it("keeps what another update has changed elsewhere in the function, and refuses a passage it does not know", () => {
    const definition = () => exec("SELECT pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure)").join("\n");
    const whole = definition(), other = "        v_event_type := 'trip.proposal_voted';\n";
    assert.equal(whole.split(other).length, 2);
    run(file(ROLLBACK));
    run(definition().replace(other, `        -- another update\n${other}`));
    run(file(MIGRATION));
    assert.match(definition(), /-- another update/);
    run(file(ROLLBACK));
    assert.match(definition(), /-- another update/);
    run(definition().replace("IF v_role = 'cancel_plan' THEN", "IF v_role IN ('cancel_plan') THEN"));
    const refused = psql(file(MIGRATION));
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /PRECONDITION FAILED \(4474\)/);
    run(whole);
  });
}

describe("decisions on a trip", { skip }, () => {
  before(open);
  after(close);
  beforeEach(() => { _resetRateLimit(); });
  describe("ideas for free time", ideas);
  describe("a problem on the way", rescue);
  describe("plans that others cannot see", hiddenPlans);
  describe("bookings", bookings);
  describe("the plan", plans);
  describe("proposals", proposals);
  describe("after the trip", closeout);
  describe("without a connection", offline);
  describe("autopilot", autopilot);
  describe("the cover of a trip", covers);
  describe("what Compass suggests", suggestions);
  describe("the update of the database", update);
});

/**
 * Somebody the organizer takes off a trip is awaited as little as somebody who left on their own: not at an open meeting
 * point, not in a subgroup, not at the meetups of the trip. Both ways off the trip go through the real routes, with the
 * trip kernel off and on, and what the database holds afterwards is compared. On two structures:
 *
 *   without 4486   the removal works as before
 *   with 4486      also what only the database can do in the transaction of the removal
 *
 * PostgREST is postgrestSqlBridge. Synthetic people; the copies are dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { invalidateFlagsCache } from "../../compass/flags.js";
import { buildTripHealthProjection } from "../../domain/trips/projections/TripHealthProjection.js";
import { _setTestFetch } from "../../lib/push.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, command, exec, kernel, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MIGRATION = () => file("../../migrations/4486_trip_removal_like_leaving.sql");
const ROLLBACK = () => file("../../../../../db/rollback/2026-12-29-4486-trip-removal-like-leaving-rollback.sql");
const installed = () => scalar("SELECT to_regprocedure('public.trip_removal_like_leaving()') IS NOT NULL") === "t";
const run = (sql: string) => { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stderr; };

type Answer = { status: number; body: Record<string, any> };
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
let pool: pg.Pool, bridge: Bridge, server: Server, origin = "", busy = 0;
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
  async query(sql) { busy += 1; try { return last(await pool.query(sql)).rows; } finally { busy -= 1; } },
  async request(statements, role, claims) {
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
/** What a route still does after its answer is over: nothing was asked of the database for a while. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 50;) { await new Promise((ok) => setTimeout(ok, 1)); quiet = busy === 0 ? quiet + 1 : 0; }
}

async function open(copy: string, withMigration: boolean): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  if (withMigration !== installed()) run(withMigration ? MIGRATION() : ROLLBACK());
  exec("INSERT INTO feature_flags(flag,enabled) VALUES('trip_operational_projections_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true");
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://trip-removal.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  _setTestFetch((async () => new Response(JSON.stringify({ data: [{ status: "ok", id: randomUUID() }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch);
  _setTestServiceClient(bridge.client);
  invalidateFlagsCache();
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", (await import("../../routes/trips.js")).default);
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
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}
async function call(who: string, method: string, path: string): Promise<Answer> {
  const res = await realFetch(origin + path, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", "idempotency-key": randomUUID() } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}
const got = (a: Answer) => `${a.status} ${JSON.stringify(a.body)}`;
async function withKernel(on: boolean, what: () => Promise<void>): Promise<void> {
  const was = scalar("SELECT enabled FROM feature_flags WHERE flag='trip_kernel_enabled'"), set = (v: unknown) => { exec(`UPDATE feature_flags SET enabled=${v} WHERE flag='trip_kernel_enabled'`); invalidateFlagsCache(); };
  assert.ok(was, "trip_kernel_enabled is not in the database");
  try { set(on); await what(); await settled(); } finally { set(was.startsWith("t")); }
}

/** A trip whose crew is together in a subgroup, at meeting points, meetups and a plan. */
function trip() {
  const t = randomUUID(), [owner, ana, ben, cam] = ["owner", "ana", "ben", "cam"].map((name) => { const id = seedUser(`rem${name}`); signedIn[id] = id; return id; }) as [string, string, string, string];
  const crew = [owner, ana, ben, cam], id = { group: randomUUID(), open: randomUUID(), here: randomUUID(), met: randomUUID(), soon: randomUUID(), past: randomUUID(), off: randomUUID(), option: randomUUID(), plan: randomUUID() };
  const each = (who: readonly string[], row: (person: string) => string) => who.map(row).join(",");
  exec(`INSERT INTO trips(id,owner_id,title,destination_city,status) VALUES('${t}','${owner}','Rome','Rome','planning');
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${t}','${owner}','owner','accepted') ON CONFLICT DO NOTHING;
    INSERT INTO trip_members(trip_id,user_id,role,status) VALUES${each([ana, ben, cam], (p) => `('${t}','${p}','member','accepted')`)};
    INSERT INTO trip_presence(trip_id,user_id,presence_state,observed_at,expires_at) VALUES${each(crew, (p) => `('${t}','${p}','available',now(),now()+interval '1 hour')`)};
    INSERT INTO trip_subgroups(id,trip_id,name,created_by) VALUES('${id.group}','${t}','Walkers','${owner}');
    INSERT INTO trip_subgroup_members(subgroup_id,user_id) VALUES${each(crew, (p) => `('${id.group}','${p}')`)};
    INSERT INTO trip_meeting_checkpoints(id,trip_id,label,lat,lng,status,closed_at) VALUES('${id.open}','${t}','Fountain',41,12,'open',NULL),('${id.here}','${t}','Bridge',41,12,'open',NULL),('${id.met}','${t}','Gate',41,12,'met',now());
    INSERT INTO trip_meeting_checkpoint_participants(checkpoint_id,user_id,arrival_state,arrived_at) VALUES
      ${each(crew, (p) => `('${id.open}','${p}','en_route',NULL),('${id.here}','${p}','arrived',now()),('${id.met}','${p}','pending',NULL)`)};
    INSERT INTO meetups(id,creator_id,title,status,trip_id,starts_at) VALUES('${id.soon}','${owner}','Coffee','active','${t}',now()+interval '3 days'),('${id.past}','${owner}','Lunch','active','${t}',now()-interval '3 days'),('${id.off}','${owner}','Tea','active','${t}',now()+interval '3 days');
    INSERT INTO meetup_time_options(id,meetup_id,proposed_date) VALUES('${id.option}','${id.soon}',current_date+3);
    INSERT INTO meetup_time_votes(option_id,user_id,vote) VALUES${each(crew, (p) => `('${id.option}','${p}','yes')`)};
    INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES${each(crew, (p) => `('${id.soon}','${p}','going'),('${id.past}','${p}','going'),('${id.off}','${p}','going')`)};
    UPDATE meetups SET status='cancelled' WHERE id='${id.off}';
    INSERT INTO trip_plan_items(id,trip_id,creator_id,title) VALUES('${id.plan}','${t}','${owner}','Museum');
    INSERT INTO trip_plan_participants(plan_id,user_id,attendance_state) VALUES${each(crew, (p) => `('${id.plan}','${p}','going')`)}`);
  /** What the trip still counts on from this person. */
  const awaited = (who: string) => rows<{ what: string }>(`SELECT 'present' AS what FROM trip_presence WHERE trip_id='${t}' AND user_id='${who}'
    UNION ALL SELECT 'in the subgroup' FROM trip_subgroup_members WHERE subgroup_id='${id.group}' AND user_id='${who}' AND left_at IS NULL
    UNION ALL SELECT c.label||' '||p.arrival_state FROM trip_meeting_checkpoint_participants p JOIN trip_meeting_checkpoints c ON c.id=p.checkpoint_id WHERE c.trip_id='${t}' AND p.user_id='${who}'
    UNION ALL SELECT 'vote' FROM meetup_time_votes WHERE option_id='${id.option}' AND user_id='${who}'
    UNION ALL SELECT m.title||' '||i.status FROM meetup_invites i JOIN meetups m ON m.id=i.meetup_id WHERE m.trip_id='${t}' AND i.user_id='${who}'
    UNION ALL SELECT 'successor' FROM trip_organizer_offers WHERE trip='${t}' AND successor='${who}' ORDER BY 1`).map((r) => r.what);
  return { t, owner, ana, ben, cam, id, awaited, attendance: (who: string) => scalar(`SELECT attendance_state FROM trip_plan_participants WHERE plan_id='${id.plan}' AND user_id='${who}'`),
    offer: (who: string) => exec(`INSERT INTO trip_organizer_offers(trip,offer,organizer,successor,version,membership) VALUES('${t}','${randomUUID()}','${owner}','${who}',0,'{}')`),
    remove: (who: string) => call(owner, "DELETE", `/trips/${t}/members/${who}`), leave: (who: string) => call(who, "POST", `/trips/${t}/leave`),
    pointForGroup: () => kernel(command({ actor_user_id: owner, trip_id: t, type: "CREATE_MEETING_CHECKPOINT", payload: { label: "Steps", lat: 41, lng: 12, subgroup_id: id.group } })),
    async expected() {
      const built = await buildTripHealthProjection(bridge.client, t, owner);
      assert.ok(built.ok, JSON.stringify(built));
      return built.projection.reasons.filter((reason) => reason.code === "REGROUP_OPEN").flatMap((reason) => reason.subjectIds ?? []);
    } };
}
const RECORD = ["Bridge arrived", "Gate pending", "Lunch going", "Tea going"];

for (const withMigration of [false, true]) describe(`off the trip by a removal, ${withMigration ? "with" : "without"} 4486`, { skip }, () => {
  const copy = `trip_removal_${withMigration ? "new" : "old"}_${process.pid}`;
  before(() => open(copy, withMigration));
  after(() => close(copy));
  for (const on of [false, true]) {
    const way = on ? "with the kernel" : "without the kernel";
    if (!withMigration) it(`the removal works, ${way}`, () => withKernel(on, async () => {
      const w = trip(), removed = await w.remove(w.ana);
      assert.ok(removed.status < 300, got(removed));
      assert.equal(scalar(`SELECT count(*) FROM trip_members WHERE trip_id='${w.t}' AND user_id='${w.ana}'`), "0");
    }));
    if (withMigration) it(`leaves nothing that the trip waits for, as leaving does, ${way}`, () => withKernel(on, async () => {
      const w = trip();
      w.offer(w.ana);
      const before = w.awaited(w.cam), removed = await w.remove(w.ana), left = await w.leave(w.ben);
      assert.ok(removed.status < 300 && left.status < 300, `${got(removed)} ${got(left)}`);
      assert.deepEqual(w.awaited(w.ana), RECORD, "what is over stays in the record");
      assert.deepEqual(w.awaited(w.ana), w.awaited(w.ben));
      assert.deepEqual([w.attendance(w.ana), w.attendance(w.ben)], ["going", "left"], "a removal leaves the attendance of plans as it is");
      assert.deepEqual(w.awaited(w.cam), before, "nobody else is touched");
      const expected = await w.expected();
      assert.deepEqual([w.ana, w.ben, w.cam].map((who) => expected.includes(who)), [false, false, true]);
      const point = w.pointForGroup();
      assert.equal(point.ok, true, JSON.stringify(point));
      assert.deepEqual([...point.result.participant_ids].sort(), [w.owner, w.cam].sort());
    }));
  }
  if (withMigration) it("other ways to lose the place count too, and a change that keeps it does not", () => {
    const w = trip(), all = w.awaited(w.ana), set = (who: string, to: string) => exec(`UPDATE trip_members SET ${to} WHERE trip_id='${w.t}' AND user_id='${who}'`);
    set(w.ana, "role='viewer'");
    set(w.ana, "role='co_host'");
    assert.deepEqual(w.awaited(w.ana), all);
    set(w.ana, "status='removed'");
    set(w.ben, "role='invited'");
    assert.deepEqual([w.awaited(w.ana), w.awaited(w.ben)], [RECORD, RECORD]);
    // The organizer is on the trip without a member row as well.
    const owner = w.awaited(w.owner);
    exec(`DELETE FROM trip_members WHERE trip_id='${w.t}' AND user_id='${w.owner}'`);
    assert.deepEqual(w.awaited(w.owner), owner);
    // An invitation held no place: withdrawing it says nothing about a meetup.
    exec(`INSERT INTO meetup_invites(meetup_id,user_id,status) VALUES('${w.id.soon}','${w.ben}','pending'); DELETE FROM trip_members WHERE trip_id='${w.t}' AND user_id='${w.ben}'`);
    assert.ok(w.awaited(w.ben).includes("Coffee pending"));
    exec(`DELETE FROM trips WHERE id='${w.t}'`);
    assert.equal(scalar(`SELECT count(*) FROM trip_members WHERE trip_id='${w.t}'`), "0");
    exec(`DELETE FROM auth.users WHERE id='${trip().ana}'`);
  });
});

describe("4486 itself", { skip }, () => {
  const copy = `trip_removal_file_${process.pid}`;
  before(() => {
    onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
    useDatabase(urlOf(copy));
    if (installed()) run(ROLLBACK());
  });
  after(() => { try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); } });

  it("ends what was left behind by earlier removals, and touches nobody who is on the trip", () => {
    const w = trip(), all = w.awaited(w.cam), owner = w.awaited(w.owner);
    exec(`DELETE FROM trip_members WHERE trip_id='${w.t}' AND user_id IN ('${w.ana}','${w.owner}'); UPDATE trip_members SET status='left' WHERE trip_id='${w.t}' AND user_id='${w.ben}'`);
    assert.deepEqual(w.awaited(w.ana), all, "before 4486 a removal clears nothing");
    run(MIGRATION());
    const gone = all.filter((what) => !["present", "in the subgroup", "Fountain en_route"].includes(what));
    assert.deepEqual([w.awaited(w.ana), w.awaited(w.ben)], [gone, gone]);
    assert.deepEqual([w.awaited(w.cam), w.awaited(w.owner)], [all, owner]);
  });
  it("goes on twice, off and on again, and refuses a text it does not know", () => {
    run(MIGRATION());
    run(ROLLBACK());
    assert.equal(installed(), false);
    assert.match(psql(ROLLBACK()).stderr, /4486 is not installed/);
    run(MIGRATION());
    assert.equal(installed(), true);
    exec("CREATE OR REPLACE FUNCTION public.trip_removal_like_leaving() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$");
    for (const sql of [MIGRATION(), ROLLBACK()]) assert.match(psql(sql).stderr, /not (a|the) text/);
  });
});

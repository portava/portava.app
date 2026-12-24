/**
 * A confirmed Buddy appointment in the hours of another confirmed plan of its trip
 * (4416_rab_appointment_overlap.sql, over 4209).
 *
 * With 4209 alone, Trips refuses the appointment and it is tried again on every sweep; the first test keeps that on
 * record. With 4416 both plans stand, the event records the override, and the timeline tells the traveler.
 * Real SQL in a throwaway copy, the production sweeper and the production timeline route. All people are synthetic.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { _setTestClient } from "../../lib/http.ts";
import timeline from "../../server/trips/readRoutes/tripProjections.ts";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { buddyWorld, type Appointment, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { lit, makeBridge } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const PROPOSAL = read("../../migrations/4416_rab_appointment_overlap.sql");
const ROLLBACK = read("../../../../../db/rollback/2026-12-24-4416-rab-appointment-overlap-rollback.sql");
const DEFINITION = "SELECT pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'') FROM pg_proc p WHERE p.oid='public.rab_repair_trip_projection(uuid)'::regprocedure";

describe("a Buddy appointment beside another confirmed plan", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld, installed: string;
  before(async () => { w = await bookingOwnerWorld("overlap"); r = await buddyWorld(w); await w.script(ROLLBACK); installed = await w.root.one(DEFINITION); }); // 4209 alone, as it was before 4416
  beforeEach(async () => {
    await w.script(PROPOSAL);
    await w.root.all("UPDATE public.rab_trip_projections SET pending=false"); // what an earlier test left behind
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  const command = (a: Appointment, type: string, payload: Json, actor = a.traveler) => r.service.one<Json>("SELECT public.trip_kernel_execute($1) v", [JSON.stringify({
    command_id: randomUUID(), actor_role: "user", idempotency_key: randomUUID(), trip_id: a.trip, actor_user_id: actor, type, payload })]);
  const at = (a: Appointment, hours: number) => new Date((a.start + hours * 3600) * 1000).toISOString();
  /** Another confirmed plan. The appointment runs from hour 0 to hour 1. */
  async function plan(a: Appointment, title: string, from: number, to: number, over: Json = {}) {
    const done = await command(a, "ADD_PLAN", { title, status: "confirmed", source_type: "event", source_id: randomUUID(), privacy_scope: "crew", day_date: at(a, from).slice(0, 10), starts_at: at(a, from), ends_at: at(a, to), ...over });
    assert.equal(done.ok, true, JSON.stringify(done));
    return done.result.id as string;
  }
  async function confirmed(a: Appointment) {
    assert.equal((await a.quote(r.service, a.traveler, "confirm", 0)).raised, undefined);
    assert.equal((await a.durable()).status, "scheduled");
  }
  const appointments = (a: Appointment) => w.root.all<Json>("SELECT id,status::text status,starts_at,ends_at FROM public.trip_plan_items WHERE trip_id=$1 AND source_type='rent_buddy' AND removed_at IS NULL", [a.trip]);
  const queue = async (a: Appointment) => (await w.root.all<Json>(`SELECT pending,last_error,plan_item_id,generation,
    round(extract(epoch FROM retry_at-now())/60)::int minutes FROM public.rab_trip_projections WHERE request_id=$1`, [a.booking]))[0]!;
  const due = (a: Appointment) => w.root.all("UPDATE public.rab_trip_projections SET retry_at=now() WHERE request_id=$1", [a.booking]);
  const lastEvent = (a: Appointment) => w.root.one<Json>("SELECT payload_json FROM public.trip_events WHERE trip_id=$1 ORDER BY aggregate_version DESC LIMIT 1", [a.trip]);
  const remove = (a: Appointment, id: string) => command(a, "REMOVE_PLAN", { item_id: id });
  /** The booking moves to other hours; its status change queues it for the trip again. */
  const moved = (a: Appointment, hours: number) => w.script(`UPDATE public.rab_trip_projections SET pending=true,retry_at=now(),generation=generation+1 WHERE request_id='${a.booking}';
    SET session_replication_role=replica; UPDATE public.rent_buddy_bookings SET rab_starts_at=rab_starts_at+interval '${hours} hours' WHERE id='${a.booking}'; SET session_replication_role=origin`);

  it("with 4209 alone: nothing is written and it is tried again for ever; 4416 then enters that same appointment", async () => {
    await w.script(ROLLBACK);
    const a = await r.appointment();
    const tour = await plan(a, "Tour", 0, 2);
    await confirmed(a);
    for (let n = 0; n < 2; n++) {
      assert.equal(await a.project(), "retry");
      assert.deepEqual(await appointments(a), [], "the appointment is not in the trip");
      assert.deepEqual(await queue(a), { pending: true, last_error: "P0001", plan_item_id: null, generation: 1, minutes: 1 });
      await due(a);
    }
    await w.script(PROPOSAL);
    assert.equal(await a.project(), "applied");
    assert.equal((await appointments(a)).length, 1);
    assert.equal((await lastEvent(a)).result.temporal_conflict.plan_id, tour);
  });

  it("both plans stand, the event records the override, and nothing is left to retry", async () => {
    const a = await r.appointment();
    const tour = await plan(a, "Tour", 0, 2);
    await confirmed(a);
    assert.equal(await a.project(), "applied");
    const [entry, ...more] = await appointments(a);
    assert.deepEqual([more.length, entry!.status, entry!.starts_at.toISOString(), entry!.ends_at.toISOString()], [0, "confirmed", at(a, 0), at(a, 1)]);
    assert.deepEqual(await w.root.all("SELECT status::text status,starts_at FROM public.trip_plan_items WHERE id=$1", [tour]), [{ status: "confirmed", starts_at: new Date(at(a, 0)) }]);
    const { pending, last_error, plan_item_id } = await queue(a);
    assert.deepEqual([pending, last_error, plan_item_id], [false, null, entry!.id]);
    const event = await lastEvent(a);
    assert.deepEqual([event.command_type, event.result.temporal_conflict], ["ADD_PLAN", { plan_id: tour, overridden: true, reason: "TRIP_TEMPORAL_CONFLICT" }]);
    assert.equal(await a.project(), "idle");
  });

  it("without an overlap no override is recorded", async () => {
    const a = await r.appointment();
    await plan(a, "Lunch", 1, 2);
    await confirmed(a);
    assert.equal(await a.project(), "applied");
    assert.equal((await lastEvent(a)).result.temporal_conflict, undefined);
  });

  it("an appointment that moves onto a plan and a commitment is moved, once", async () => {
    const a = await r.appointment();
    await confirmed(a);
    assert.equal(await a.project(), "applied");
    const [entry] = await appointments(a);
    const tour = await plan(a, "Tour", 3, 5);
    const train = await w.root.one<string>("INSERT INTO public.trip_commitments(trip_id,type,starts_at,required_arrival_at) VALUES ($1,'event',$2,$2) RETURNING id", [a.trip, at(a, 3.5)]);
    await w.script(ROLLBACK);
    await moved(a, 3);
    assert.equal(await a.project(), "retry", "with 4209 alone the trip keeps the old hours");
    assert.equal((await appointments(a))[0]!.starts_at.toISOString(), at(a, 0));
    await w.script(PROPOSAL);
    await due(a);
    assert.equal(await a.project(), "applied");
    const now = await appointments(a);
    assert.deepEqual(now.map((i) => [i.id, i.status, i.starts_at.toISOString()]), [[entry!.id, "confirmed", at(a, 3)]]);
    assert.deepEqual((await lastEvent(a)).result.temporal_conflict, { commitment_id: train, plan_id: tour, overridden: true, reason: "TRIP_TEMPORAL_CONFLICT" });
  });

  it("another refusal is named, tried again each hour, entered once it is cured, and given up a week after the appointment", async () => {
    const a = await r.appointment();
    const owner = await r.person("owner");
    await confirmed(a);
    await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'owner','accepted') ON CONFLICT DO NOTHING", [a.trip, owner]);
    await w.script(`SET session_replication_role=replica; UPDATE public.trips SET owner_id='${owner}' WHERE id='${a.trip}';
      UPDATE public.trip_members SET role='member',status='left' WHERE trip_id='${a.trip}' AND user_id='${a.traveler}'; SET session_replication_role=origin`);
    assert.equal(await a.project(), "refused");
    assert.deepEqual(await queue(a), { pending: true, last_error: "TRIP_AUTH_NOT_CREW", plan_item_id: null, generation: 1, minutes: 60 });
    assert.equal(await a.project(), "idle", "not due again yet");

    await w.root.all("UPDATE public.trip_members SET status='accepted' WHERE trip_id=$1 AND user_id=$2", [a.trip, a.traveler]);
    await due(a);
    assert.equal(await a.project(), "applied", "the traveler is back in the trip");
    const [entry] = await appointments(a);

    // The traveler took it off the plan, and the appointment lies in the past.
    assert.equal((await remove(a, entry!.id)).ok, true);
    const start = Date.parse(at(a, 0)), daysAgo = (days: number) => Math.round((Date.now() - days * 86_400_000 - start) / 3_600_000);
    await moved(a, daysAgo(6));
    assert.equal(await a.project(), "refused");
    assert.equal((await queue(a)).pending, true, "over for six days: still tried");
    await moved(a, -48);
    assert.equal(await a.project(), "refused");
    const gone = await queue(a);
    assert.deepEqual([gone.pending, gone.last_error], [false, "TRIP_PLAN_NOT_FOUND"]);
    await due(a);
    assert.equal(await a.project(), "idle");
    assert.deepEqual(await appointments(a), []);
  });

  it("a fault that passes is retried after a minute, any other error after an hour, both in words", async () => {
    const a = await r.appointment();
    await confirmed(a);
    const failing = (code: string) => w.script(`CREATE OR REPLACE FUNCTION public.test_fail() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'made to fail' USING ERRCODE='${code}'; END $f$;
      DROP TRIGGER IF EXISTS test_fail ON public.trip_plan_items; CREATE TRIGGER test_fail BEFORE INSERT ON public.trip_plan_items FOR EACH ROW EXECUTE FUNCTION public.test_fail()`);
    try {
      for (const [code, answer, minutes] of [["40P01", "retry", 1], ["55P03", "retry", 1], ["53300", "retry", 1], ["23505", "refused", 60]] as const) {
        await failing(code);
        await due(a);
        assert.equal(await a.project(), answer, code);
        assert.deepEqual(await queue(a), { pending: true, last_error: `${code}: made to fail`, plan_item_id: null, generation: 1, minutes });
      }
      // Long over: an error is still no reason to give the appointment up.
      await moved(a, -24 * 365 * 30);
      assert.equal(await a.project(), "refused");
      assert.equal((await queue(a)).pending, true);
    } finally { await w.script("DROP TRIGGER test_fail ON public.trip_plan_items"); }
    await due(a);
    assert.equal(await a.project(), "applied");
    assert.equal((await queue(a)).last_error, null);
  });

  it("a cancelled appointment leaves its hours, also when the traveler had already taken it off the plan", async () => {
    const [kept, taken] = [await r.appointment(), await r.appointment()];
    for (const a of [kept, taken]) { await confirmed(a); assert.equal(await a.project(), "applied"); }
    const [entry] = await appointments(kept);
    assert.equal((await remove(taken, (await appointments(taken))[0]!.id)).ok, true);
    for (const a of [kept, taken]) {
      assert.equal(await a.cancel(), 1);
      assert.equal(await a.project(), "applied");
      const { pending, last_error } = await queue(a);
      assert.deepEqual([pending, last_error], [false, null]);
    }
    assert.deepEqual(await appointments(kept), [{ id: entry!.id, status: "cancelled", starts_at: null, ends_at: null }]);
    assert.deepEqual(await appointments(taken), []);
  });

  it("an appointment that ended early gets its real hours beside the other plan", async () => {
    const a = await r.appointment();
    await plan(a, "Tour", 0, 2);
    await confirmed(a);
    assert.equal(await a.project(), "applied");
    // What rab_plan_end_segment leaves behind (4406), without the session that leads to it.
    await w.script(`SET session_replication_role=replica; UPDATE public.rent_buddy_bookings SET started_at='${at(a, 0.25)}',rab_assignment_ended_at='${at(a, 0.75)}' WHERE id='${a.booking}';
      SET session_replication_role=origin; UPDATE public.rab_trip_projections SET pending=true,retry_at=now() WHERE request_id='${a.booking}'`);
    assert.equal(await a.project(), "applied");
    assert.deepEqual((await appointments(a)).map((i) => [i.status, i.starts_at.toISOString(), i.ends_at.toISOString()]), [["confirmed", at(a, 0.25), at(a, 0.75)]]);
  });

  it("the production sweeper goes past a refused appointment to the next, with and without the proposal", async () => {
    const [stuck, next] = [await r.appointment(), await r.appointment()];
    await confirmed(stuck); await confirmed(next);
    await w.root.all("UPDATE public.rab_trip_projections SET retry_at=now()-interval '1 minute' WHERE request_id=$1", [stuck.booking]);
    await w.script(`SET session_replication_role=replica; UPDATE public.trip_members SET status='left' WHERE trip_id='${stuck.trip}';
      UPDATE public.trips SET owner_id='${next.traveler}' WHERE id='${stuck.trip}'; SET session_replication_role=origin`);
    const api = await r.api();
    assert.equal((await api.tick()).ran, true);
    assert.equal((await queue(stuck)).last_error, "TRIP_AUTH_NOT_CREW");
    assert.equal((await appointments(next)).length, 1, "the next one is in its trip in the same sweep");

    await w.script(ROLLBACK);
    const plain = await r.appointment();
    await confirmed(plain);
    await w.root.all("UPDATE public.rab_trip_projections SET pending=false WHERE request_id=$1", [stuck.booking]);
    assert.equal((await api.tick()).ran, true);
    assert.equal((await appointments(plain)).length, 1, "this server works where the change is not applied");
  });

  it("the timeline tells the traveler of the conflict, and nobody else of the appointment", async () => {
    const a = await r.appointment();
    const friend = await r.person("friend");
    await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ($1,$2,'member','accepted')", [a.trip, friend]);
    // The timeline compares only hours it can place, so the trip needs a time zone (services/PlanItemTime.ts).
    await w.root.all("UPDATE public.trips SET timezone='Europe/Lisbon' WHERE id=$1", [a.trip]);
    const tour = await plan(a, "Tour", 0, 2);
    await confirmed(a);
    assert.equal(await a.project(), "applied");
    const [entry] = await appointments(a);

    const pool = new pg.Pool({ connectionString: w.url, max: 4 });
    const last = (x: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(x) ? x.at(-1)! : x);
    const bridge = makeBridge({
      query: async (sql) => last(await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const s of statements) out = last(await c.query(s));
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    }, { url: "https://overlap.invalid", tokens: () => ({ [a.traveler]: a.traveler, [friend]: friend }) });
    _setTestServiceClient(bridge.client);
    _setTestClient(bridge.client, true);
    const app = express();
    app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, info() {}, debug() {} } }); next(); });
    app.use(timeline);
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((done) => server.once("listening", done));
      const seen = async (person: string) => {
        const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/trips/${a.trip}/timeline`, { headers: { authorization: `Bearer ${person}` } });
        const body = (await res.json()) as Json;
        assert.equal(res.status, 200, JSON.stringify([body, bridge.failed, bridge.unmodelled]));
        return body;
      };
      const mine = await seen(a.traveler);
      assert.deepEqual(mine.conflicts.map((c: Json) => [c.kind, [...c.planIds].sort()]), [["PLAN_OVERLAP", [tour, entry!.id].sort()]]);
      assert.deepEqual(mine.days.flatMap((d: Json) => d.conflictIds).sort(), [tour, entry!.id].sort());
      const theirs = await seen(friend);
      assert.deepEqual([theirs.conflicts, theirs.itemCount], [[], 1]);
      assert.ok(!JSON.stringify(theirs).includes(entry!.id));
    } finally {
      server.closeAllConnections(); await new Promise((done) => server.close(done)); await pool.end();
      _setTestClient(null as any, false); _setTestServiceClient(null as any);
    }
  });

  it("installs twice, comes off exactly, and refuses a function it does not know", async () => {
    await w.script(PROPOSAL);
    assert.notEqual(await w.root.one(DEFINITION), installed);
    await w.script(ROLLBACK);
    assert.equal(await w.root.one(DEFINITION), installed);
    await w.script(installed.slice(0, installed.lastIndexOf("$function$")).replace("RETURN 'applied'", "RETURN 'other'") + "$function$");
    for (const sql of [PROPOSAL, ROLLBACK]) {
      await assert.rejects(w.script(sql), /PRECONDITION FAILED|ROLLBACK REFUSED/);
      await w.script("ROLLBACK");
    }
    assert.match(await w.root.one(DEFINITION), /RETURN 'other'/);
    await w.script(installed.slice(0, installed.lastIndexOf("$function$")) + "$function$");
  });
});

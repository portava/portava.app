/**
 * A confirmed Buddy appointment reaches the plan of its trip, also beside another confirmed plan
 * (proposals/rab_trip_projection_overlap.sql).
 *
 * public.rab_repair_trip_projection asks the trip kernel to add the appointment. Since 2795 the kernel refuses a plan
 * that overlaps a confirmed one unless the command says override_conflicts. As 4209 left it, the function did not say it:
 * the appointment never appeared and was asked again every minute. The first case shows that on the installed function,
 * so every case after it starts from a failure that was seen.
 *
 * Bookings, plans and commitments are written by their own functions (rab_quote_action, trip_kernel_execute). What the
 * traveller sees is read over HTTP from the mounted route, through PostgREST. Everything is in a copy of the database.
 *
 * Run: LOCAL_DB_URL=postgresql://... TRIPS_LOCAL_POSTGREST=/path/to/postgrest \
 *   node --import tsx/esm --test src/test/db/rabTripProjectionOverlap.db.test.ts
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import express from "express";

import { _setTestClient } from "../../lib/http.ts";
import { getSweepStatus, startBuddyRequestSweeper, stopBuddyRequestSweeper } from "../../lib/rentBuddyRequestSweeper.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import tripProjections from "../../server/trips/readRoutes/tripProjections.ts";
import { HAVE_DB, command, exec, jsonLiteral, kernel, psql, rows, scalar, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const read = (name: string) => readFileSync(new URL(`./proposals/${name}.sql`, import.meta.url), "utf8");
const PROPOSAL = read("rab_trip_projection_overlap");
const ROLLBACK = read("rab_trip_projection_overlap.rollback");
const FUNCTION = "public.rab_repair_trip_projection(uuid)";
const FAR = Math.floor(Date.parse("2041-06-01T00:00:00Z") / 1000);

interface Queued { pending: boolean; last_error: string | null; plan_item_id: string | null; wait: number }
interface Plan { id: string; title: string; status: string; starts_at: string | null; ends_at: string | null }

/** One traveller with a mate on a trip in Lisbon, and two Buddies who can both be booked. The kernel is switched on. */
function world() {
  const traveler = seedUser("overlap_traveler"), mate = seedUser("overlap_mate");
  const market = `overlap-${traveler.slice(0, 8)}`, service = "fixture-service";
  const buddies = [seedUser("overlap_buddy"), seedUser("overlap_other_buddy")].map((user) => ({ user, id: randomUUID() }));
  const facts = { market, services: [service], account_ok: true, market_open: true, verified: true, transport: { clearances: [], seats: {} } };
  exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES('trip_kernel_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true;
    UPDATE public.profiles SET verification_level='id_verified' WHERE id IN ('${traveler}',${buddies.map((b) => `'${b.user}'`).join(",")});
    ${buddies.map((b) => `
    INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES('${b.user}','stripe','live','verified',true);
    INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
      VALUES('${b.id}','${b.user}','${market}','active',true,'active',40,false);
    SELECT public.rab_publish_provider('${b.id}',1,1,${FAR * 2},${jsonLiteral(facts)});`).join("")}`);

  const done = (actor: string, trip: string, type: string, payload: object) => {
    const r = kernel(command({ actor_user_id: actor, trip_id: trip, type, payload }));
    assert.equal(r.ok, true, `${type}: ${JSON.stringify(r)}`);
    return r.result;
  };
  /** A trip of the traveller and the mate, on the clock of Lisbon. */
  const trip = (first: string, last: string): string => {
    const id = randomUUID();
    done(traveler, id, "CREATE_TRIP", { title: "Overlap", destination_city: "Lisbon", destination_country: "Portugal", visibility: "private", start_date: first, end_date: last });
    done(traveler, id, "UPDATE_TRIP", { patch: { timezone: "Europe/Lisbon" } });
    done(traveler, id, "ADD_PARTICIPANT", { user_id: mate, role: "member" });
    return id;
  };
  const confirmed = (by: string, id: string, title: string, from: string, to: string, more: object = {}): string =>
    done(by, id, "ADD_PLAN", { title, status: "confirmed", category: "activity", day_date: from.slice(0, 10), starts_at: from, ends_at: to, location_is_private: false, ...more }).id;

  /** A quote for this hour from one Buddy, accepted by the Buddy and confirmed by the traveller. */
  function book(tripId: string, at: string, { hours = 2, by = 0, replaces }: { hours?: number; by?: number; replaces?: { id: string; digest: string } } = {}) {
    const id = randomUUID(), digest = replaces?.digest ?? randomBytes(32).toString("hex"), start = Date.parse(at) / 1000, b = buddies[by]!;
    const terms = { market, service, start, end: start + hours * 3600, required: {}, preferred: {} };
    const act = (actor: string, action: string) => `SELECT public.rab_quote_action('${actor}',q.id,q.buddy_id,q.rab_quote_version,q.rab_generation,'${action}','${id}-${action}',
      1,${FAR * 2},1,public.rab_read_party_fence('${traveler}',q.buddy_id)) FROM public.rent_buddy_bookings q WHERE q.id='${id}';`;
    exec(`SET LOCAL ROLE service_role; SET LOCAL TIME ZONE 'UTC';
      ${replaces ? "" : `SELECT public.rab_ingest_inventory('${traveler}','${digest}',1,1,${FAR * 2},${jsonLiteral(terms)},${jsonLiteral(buddies.map((x) => ({ id: x.id, time_zone: "UTC" })))});`}
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,
          cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,rab_quote_version,rab_source_version,
          rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_supersedes,rab_expected_quote,rab_expected_generation)
        SELECT '${id}','${b.id}','${traveler}','${tripId}','${market}','${service}',to_timestamp(${start})::date,to_timestamp(${start})::time,${hours},1,${hours * 40},0,
          ${hours * 40},'requested',${hours * 4000},to_timestamp(${start}),'UTC','Station','${digest}',1,1,1,public.rab_read_party_fence('${traveler}','${b.id}'),${FAR * 2},
          to_timestamp(${start}),${replaces ? `p.id,p.rab_quote_version,p.rab_generation FROM public.rent_buddy_bookings p WHERE p.id='${replaces.id}'` : "NULL,NULL,NULL"};
      ${act(b.user, "accept")} ${act(traveler, "confirm")}`, { single: true });
    assert.equal(scalar(`SELECT status FROM public.rent_buddy_bookings WHERE id='${id}'`), "scheduled", "the booking is confirmed");
    return { id, digest, buddy: b, release: () => exec(`SET LOCAL ROLE service_role; ${act(b.user, "release")}`, { single: true }) };
  }

  /** What the sweep and the confirm route call. Null is the sweep: whatever is due. */
  const repair = (request: string | null): string =>
    exec(`SET LOCAL ROLE service_role; SELECT public.rab_repair_trip_projection(${request ? `'${request}'` : "NULL"});`, { single: true })[0]!;
  const queued = (request: string): Queued =>
    rows<Queued>(`SELECT pending, last_error, plan_item_id, extract(epoch FROM retry_at-now())::float8 AS wait FROM public.rab_trip_projections WHERE request_id='${request}'`)[0]!;
  /** The wait is over. Only the clock of the queue is moved. */
  const waited = (request: string) => exec(`UPDATE public.rab_trip_projections SET retry_at=now()-interval '1 second' WHERE request_id='${request}'`);
  const appointments = (request: string): Plan[] =>
    rows<Plan>(`SELECT id,title,status,starts_at,ends_at FROM public.trip_plan_items WHERE source_type='rent_buddy' AND source_id='${request}' AND removed_at IS NULL`);
  const plan = (id: string) => rows<Record<string, unknown>>(`SELECT * FROM public.trip_plan_items WHERE id='${id}'`)[0]!;
  const lastEvent = (tripId: string) =>
    rows<{ type: string; payload_json: any }>(`SELECT type,payload_json FROM public.trip_events WHERE trip_id='${tripId}' ORDER BY aggregate_version DESC LIMIT 1`)[0]!;
  return { traveler, mate, done, trip, confirmed, book, repair, queued, waited, appointments, plan, lastEvent };
}

/** The traveller is no longer on the trip: the mate has it now. */
const leaves = (w: ReturnType<typeof world>, trip: string) =>
  exec(`UPDATE public.trips SET owner_id='${w.mate}' WHERE id='${trip}'; DELETE FROM public.trip_members WHERE trip_id='${trip}' AND user_id='${w.traveler}'`);

/** The trip routes on loopback, over PostgREST on this database. `people` are those whose id counts as a token. */
async function overHttp(database: string, people: string[], work: (get: (who: string, path: string) => Promise<any>) => Promise<void>): Promise<void> {
  const binary = process.env["TRIPS_LOCAL_POSTGREST"];
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const portOf = async (server: { once: unknown; address(): unknown }) => { await once(server as never, "listening"); return (server.address() as { port: number }).port; };
  const probe = createServer().listen(0, "127.0.0.1"), port = await portOf(probe);
  await new Promise<void>((closed) => probe.close(() => closed()));
  const rest = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
  const claims = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 300 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${claims}.${createHmac("sha256", secret).update(claims).digest("base64url")}`;
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env, PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon",
    PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");
  const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) } });
  client.auth.getUser = (async (id?: string) => ({ data: { user: id && people.includes(id) ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null })) as typeof client.auth.getUser;
  _setTestClient(client, true);
  _setTestServiceClient(client);
  const app = express();
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  app.use("/api", tripProjections);
  const server = app.listen(0, "127.0.0.1");
  try {
    const origin = `http://127.0.0.1:${await portOf(server)}`;
    let ready = false;
    for (let i = 0; i < 100 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((later) => setTimeout(later, 50));
    }
    assert.ok(ready, "Local database gateway is available");
    await work(async (who, path) => {
      const r = await fetch(origin + path, { headers: { authorization: `Bearer ${who}` } }), body = await r.json();
      assert.equal(r.status, 200, JSON.stringify(body));
      return body;
    });
  } finally {
    _setTestClient(null as never);
    _setTestServiceClient(null);
    server.close();
    gateway.kill();
    await ended;
  }
}

const between = (wait: number, low: number, high: number) => assert.ok(wait > low && wait <= high, `it waits ${Math.round(wait)} s, not between ${low} and ${high}`);
const at = (value: string | null) => (value === null ? null : new Date(value).toISOString());
const definition = () => scalar(`SELECT encode(sha256(convert_to(pg_get_functiondef(oid)||proacl::text||proowner::text,'UTF8')),'hex') FROM pg_proc WHERE oid='${FUNCTION}'::regprocedure`);
const asInstalled = () => { exec(ROLLBACK); };
const proposed = () => { exec(PROPOSAL); };

describe("a Buddy appointment beside another confirmed plan", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
  it("O1 as installed it never arrives: refused, asked again a minute later, refused again; the proposal then adds it", () => onOwnCopy("rab_overlap_stuck", async () => {
    asInstalled();
    const w = world(), trip = w.trip("2041-07-01", "2041-07-05");
    const tour = w.confirmed(w.mate, trip, "Boat tour", "2041-07-02T09:00:00Z", "2041-07-02T12:00:00Z");
    const before = w.plan(tour), booking = w.book(trip, "2041-07-02T11:00:00Z");
    for (const attempt of [1, 2]) {
      assert.equal(w.repair(booking.id), "retry", `attempt ${attempt}`);
      assert.deepEqual(w.appointments(booking.id), [], "no plan was written");
      const q = w.queued(booking.id);
      assert.deepEqual([q.pending, q.last_error, q.plan_item_id], [true, "P0001", null], "still queued, and nothing says why");
      between(q.wait, 50, 60);
      if (attempt === 1) w.waited(booking.id);
    }
    // What the kernel said, and the function did not keep.
    const said = kernel(command({ actor_user_id: w.traveler, trip_id: trip, type: "ADD_PLAN", payload: { title: "Same hours", starts_at: "2041-07-02T11:00:00Z", ends_at: "2041-07-02T13:00:00Z" } }));
    assert.deepEqual([said.ok, said.reason, said.plan_id], [false, "TRIP_TEMPORAL_CONFLICT", tour]);

    proposed();
    w.waited(booking.id);
    assert.equal(w.repair(null), "applied", "the next sweep finds it, without any repair by hand");
    const [added, ...more] = w.appointments(booking.id);
    assert.deepEqual([more, added!.status, at(added!.starts_at), at(added!.ends_at)], [[], "confirmed", "2041-07-02T11:00:00.000Z", "2041-07-02T13:00:00.000Z"]);
    assert.deepEqual(w.plan(tour), before, "the tour is untouched");
    const q = w.queued(booking.id);
    assert.deepEqual([q.pending, q.last_error, q.plan_item_id], [false, null, added!.id]);
    const event = w.lastEvent(trip);
    assert.deepEqual([event.type, event.payload_json.result.temporal_conflict], ["trip.plan_added", { plan_id: tour, overridden: true, reason: "TRIP_TEMPORAL_CONFLICT" }]);
    const version = scalar(`SELECT version FROM public.trips WHERE id='${trip}'`);
    for (const step of ["write", "verify_replay"]) assert.equal(JSON.parse(scalar(`SELECT public.trip_snapshot_${step}('${trip}',${version})`)!).ok, true, `the trip still replays: ${step}`);
    assert.equal(w.repair(null), "idle");
    assert.equal(w.appointments(booking.id).length, 1, "once");
  }));

  it("O2 a replacement Buddy for the same hours, with a plan and a deadline there by now: the same plan is confirmed again", () => onOwnCopy("rab_overlap_update", async () => {
    const run = (install: () => void) => {
      install();
      const w = world(), trip = w.trip("2041-07-01", "2041-07-05");
      const first = w.book(trip, "2041-07-02T11:00:00Z");
      assert.equal(w.repair(first.id), "applied");
      const [item] = w.appointments(first.id);
      first.release();
      assert.equal(w.repair(first.id), "applied");
      assert.deepEqual(w.appointments(first.id).map((p) => [p.id, p.status, p.starts_at]), [[item!.id, "tentative", null]], "the hours are free while there is no Buddy");
      const lunch = w.confirmed(w.traveler, trip, "Lunch", "2041-07-02T12:00:00Z", "2041-07-02T13:00:00Z");
      const second = w.book(trip, "2041-07-02T11:00:00Z", { by: 1, replaces: first });
      return { w, trip, first, second, item: item!, lunch };
    };
    const old = run(asInstalled);
    assert.equal(old.w.repair(old.first.id), "retry");
    assert.deepEqual(old.w.appointments(old.first.id).map((p) => [p.status, p.starts_at]), [["tentative", null]], "as installed the traveller still reads that no Buddy comes");

    const now = run(proposed);
    const deadline = now.w.done(now.w.traveler, now.trip, "ADD_COMMITMENT", { type: "booking", starts_at: "2041-07-02T12:30:00Z", required_arrival_at: "2041-07-02T12:15:00Z" }).id;
    assert.equal(now.w.repair(now.first.id), "applied");
    assert.deepEqual(now.w.appointments(now.first.id), [{ id: now.item.id, title: "Buddy appointment", status: "confirmed", starts_at: now.item.starts_at, ends_at: now.item.ends_at }]);
    const event = now.w.lastEvent(now.trip);
    assert.deepEqual([event.type, event.payload_json.result.temporal_conflict],
      ["trip.plan_updated", { plan_id: now.lunch, commitment_id: deadline, overridden: true, reason: "TRIP_TEMPORAL_CONFLICT" }]);
  }));

  it("O3 an appointment that overlaps nothing records no override", () => onOwnCopy("rab_overlap_none", async () => {
    proposed();
    const w = world(), trip = w.trip("2041-07-01", "2041-07-05");
    w.confirmed(w.mate, trip, "Until eleven", "2041-07-02T09:00:00Z", "2041-07-02T11:00:00Z");
    const booking = w.book(trip, "2041-07-02T11:00:00Z");
    assert.equal(w.repair(booking.id), "applied");
    assert.equal(w.appointments(booking.id).length, 1);
    assert.equal(w.lastEvent(trip).payload_json.result.temporal_conflict, undefined);
  }));

  it("O4 a refusal names the kernel's reason, waits an hour, holds up no other appointment, and heals when the reason is gone", () => onOwnCopy("rab_overlap_refused", async () => {
    proposed();
    const w = world(), trip = w.trip("2041-07-01", "2041-07-05"), other = w.trip("2041-07-01", "2041-07-05");
    // The traveller is no longer on the trip they booked for.
    const away = w.book(trip, "2041-07-02T11:00:00Z");
    leaves(w, trip);
    const next = w.book(other, "2041-07-03T11:00:00Z");
    assert.deepEqual([w.repair(null), w.repair(null), w.repair(null)], ["refused", "applied", "idle"], "the refused one is not taken again at once");
    assert.equal(w.appointments(next.id).length, 1);
    const q = w.queued(away.id);
    assert.deepEqual([q.pending, q.last_error, w.appointments(away.id)], [true, "TRIP_AUTH_NOT_CREW", []]);
    between(q.wait, 3500, 3600);

    exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES('${trip}','${w.traveler}','member','accepted')`);
    w.waited(away.id);
    assert.equal(w.repair(null), "applied");
    assert.equal(w.appointments(away.id).length, 1);
    assert.deepEqual([w.queued(away.id).pending, w.queued(away.id).last_error], [false, null]);

    // A traveller who took it off the plan by hand does not get it back.
    w.done(w.traveler, other, "REMOVE_PLAN", { item_id: w.appointments(next.id)[0]!.id });
    next.release();
    assert.deepEqual([w.repair(next.id), w.queued(next.id).last_error, w.appointments(next.id)], ["refused", "TRIP_PLAN_NOT_FOUND", []]);
  }));

  it("O5 a refusal is asked no more once the appointment is over, and a change of the booking queues it again", () => onOwnCopy("rab_overlap_over", async () => {
    proposed();
    const w = world(), trip = w.trip("2041-07-01", "2041-07-05");
    const booking = w.book(trip, "2041-07-02T11:00:00Z");
    leaves(w, trip);
    // The agreed hours are immutable, so only this fixture moves them, to an appointment that ended a minute ago.
    exec(`SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET rab_starts_at=now()-interval '121 minutes' WHERE id='${booking.id}'`, { single: true });
    assert.equal(w.repair(booking.id), "refused");
    assert.deepEqual([w.queued(booking.id).pending, w.queued(booking.id).last_error], [false, "TRIP_AUTH_NOT_CREW"], "the reason stays readable");
    w.waited(booking.id);
    assert.equal(w.repair(null), "idle");
    exec(`SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET rab_starts_at='2041-07-02T11:00:00Z' WHERE id='${booking.id}'`, { single: true });
    booking.release();
    assert.deepEqual([w.queued(booking.id).pending, w.queued(booking.id).last_error], [true, null]);
  }));

  it("O6 an error that is no refusal keeps its code and is asked again after a minute", () => onOwnCopy("rab_overlap_error", async () => {
    proposed();
    const w = world(), trip = w.trip("2041-07-01", "2041-07-05");
    const booking = w.book(trip, "2041-07-02T11:00:00Z");
    // A kernel that finds the trip locked, for this one call.
    const out = exec(`BEGIN;
      CREATE OR REPLACE FUNCTION public.trip_kernel_execute(p_command jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'locked' USING ERRCODE='55P03'; END $$;
      SELECT public.rab_repair_trip_projection('${booking.id}');
      SELECT last_error||' '||pending||' '||(retry_at=now()+interval '1 minute') FROM public.rab_trip_projections WHERE request_id='${booking.id}';
      ROLLBACK;`);
    assert.deepEqual(out, ["retry", "55P03 true true"]);
  }));

  it("O7 it installs twice, rolls back to exactly what was there, and touches no definition it does not know", () => onOwnCopy("rab_overlap_install", async () => {
    asInstalled();
    const installed = definition();
    proposed();
    const after = definition();
    assert.notEqual(after, installed);
    proposed();
    assert.equal(definition(), after);
    asInstalled();
    assert.equal(definition(), installed, "text, rights, owner and settings");
    exec(`CREATE OR REPLACE FUNCTION public.rab_repair_trip_projection(p_request uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$ SELECT 'later' $$`);
    const later = definition();
    for (const [file, words] of [[PROPOSAL, /PRECONDITION FAILED/], [ROLLBACK, /ROLLBACK REFUSED/]] as const) {
      const r = psql(file);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, words);
      assert.equal(definition(), later);
    }
  }));

  it("O8 the traveller reads on the timeline which plans overlap, and nobody else is told of the private appointment", () => onOwnCopy("rab_overlap_timeline", async (database) => {
    proposed();
    const w = world();
    await overHttp(database, [w.traveler, w.mate], async (get) => {
      /** What a person reads: the pairs on the conflicts card, the days that carry the mark, and the items with a badge. */
      const reads = async (who: string, trip: string) => {
        const t = await get(who, `/api/trips/${trip}/timeline`);
        const items: any[] = t.days.flatMap((d: any) => d.items), title = (id: string) => items.find((i) => i.id === id)?.title;
        return {
          card: t.conflicts.map((c: any) => c.planIds.map(title).join(" + ")),
          days: t.days.filter((d: any) => d.conflictIds.length > 0).map((d: any) => d.iso),
          badges: items.filter((i) => i.warnings.includes("time_overlap")).map((i) => i.title),
          shown: items.map((i) => i.title),
        };
      };
      const beside = (title: string, from: string, to: string, at: string, more: object = {}) => {
        const trip = w.trip("2041-07-01", "2041-07-05"), other = w.confirmed(w.mate, trip, title, from, to, more), booking = w.book(trip, at);
        assert.equal(w.repair(booking.id), "applied");
        assert.equal(w.lastEvent(trip).payload_json.result.temporal_conflict?.plan_id, other, `${title}: the kernel saw an overlap`);
        return trip;
      };
      const none = { card: [], days: [], badges: [] };
      // Lisbon is one hour ahead of UTC then: the appointment is from 11:00 to 13:00 there, the tour until 12:00.
      const tour = beside("Tour", "2041-07-02T09:00:00Z", "2041-07-02T12:00:00Z", "2041-07-02T10:00:00Z");
      const both = ["Tour", "Buddy appointment"];
      assert.deepEqual(await reads(w.traveler, tour), { card: ["Tour + Buddy appointment"], days: ["2041-07-02"], badges: both, shown: both });
      assert.deepEqual(await reads(w.mate, tour), { ...none, shown: ["Tour"] }, "the mate learns neither of the appointment nor that something is there");

      const hike = beside("Hike", "2041-07-02T09:00:00Z", "2041-07-03T18:00:00Z", "2041-07-03T14:00:00Z");
      assert.deepEqual(await reads(w.traveler, hike), { card: ["Hike + Buddy appointment"], days: ["2041-07-02", "2041-07-03"], badges: ["Hike", "Buddy appointment"], shown: ["Hike", "Buddy appointment"] }, "a plan that began the day before");

      const hotel = beside("Hotel", "2041-07-01T15:00:00Z", "2041-07-05T11:00:00Z", "2041-07-04T14:00:00Z", { category: "accommodation" });
      assert.deepEqual(await reads(w.traveler, hotel), { ...none, shown: ["Hotel", "Buddy appointment"] }, "going out during a stay is no conflict");

      // The kernel compares the digits of a typed hour with an instant. On Lisbon's clock this one begins as the tour ends.
      const after = beside("Tour", "2041-07-05T09:00:00Z", "2041-07-05T12:00:00Z", "2041-07-05T11:00:00Z");
      assert.deepEqual(await reads(w.traveler, after), { ...none, shown: both }, "the kernel's record alone would have been wrong");
    });
  }));

  it("O9 the running sweep gets past a refused appointment to the next one", () => onOwnCopy("rab_overlap_sweep", async (database) => {
    proposed();
    const w = world(), left = w.trip("2041-07-01", "2041-07-05"), trip = w.trip("2041-07-01", "2041-07-05");
    const refused = w.book(left, "2041-07-02T11:00:00Z");
    leaves(w, left);
    const next = w.book(trip, "2041-07-03T11:00:00Z");
    await overHttp(database, [w.traveler], async () => {
      const real = globalThis.setTimeout;
      let tick: (() => void) | undefined;
      globalThis.setTimeout = ((fn: () => void, ...rest: []) => (fn.name === "tick" ? (tick ??= fn, { unref() {} }) : real(fn, ...rest))) as typeof setTimeout;
      try {
        startBuddyRequestSweeper();
        assert.ok(tick, "a pass is planned");
        tick();
        for (let i = 0; i < 200 && !getSweepStatus().lastRunAt; i++) await new Promise((later) => real(later, 50));
      } finally { stopBuddyRequestSweeper(); globalThis.setTimeout = real; }
    });
    assert.deepEqual([w.appointments(next.id).length, w.queued(refused.id).last_error, w.queued(refused.id).pending], [1, "TRIP_AUTH_NOT_CREW", true]);
  }));
});

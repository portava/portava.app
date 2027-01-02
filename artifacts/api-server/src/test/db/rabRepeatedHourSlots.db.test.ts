/**
 * Which hours of a Buddy may stand beside each other, above all when the clocks change (migration 4468 over 4202).
 *
 *   as migrated         a copy of the database this suite is given, with 4468
 *   the earlier rule    the same without 4468 and with fixtures/earlierBuddySlotRule.sql, where it is not there yet.
 *                       The second appointment of a repeated hour is refused there: a check that names a fault must fail.
 *   repaired            that copy after 4468. Every check passes.
 *
 * The appointments go over HTTP through the real routes (request, the Buddy's accept, the traveler's confirm) to
 * PostgreSQL. PostgREST is postgrestSqlBridge. What only the database decides is written to it directly: `held` puts
 * rows with their instants, hours and buffers into the table, without the triggers, so that only the rules answer.
 * Synthetic people; the copies are dropped afterwards.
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
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { tzOffsetMinutes } from "../../services/airport/AirportTime.js";
import { civilAppointment } from "../../services/rentBuddy/AppointmentClock.js";
import { appointmentProof } from "../../services/rentBuddy/AppointmentInventory.js";
import { appointmentTerms, requestDigest } from "../../services/rentBuddy/AppointmentMatcher.js";
import { HAVE_DB, LOCAL_DB_URL, exec, jsonLiteral, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";
import { pressedPostgresConnection, pressedPostgresServer } from "./pressedPostgres.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const REPAIR = file("../../migrations/4468_rab_exact_slots_only.sql");
const BACK = file("../../../../../db/rollback/2026-12-28-4468-rab-exact-slots-only-rollback.sql");
const EARLIER = file("../fixtures/earlierBuddySlotRule.sql");
const TABLE = "public.rent_buddy_bookings";
const NEWER = ["rab_active_booking_no_overlap", "rab_exact_booking_no_overlap", "rab_mixed_booking_no_overlap"];
const hasRule = (name: string) => scalar(`SELECT count(*) FROM pg_constraint WHERE conrelid='${TABLE}'::regclass AND conname='${name}'`) === "1";
const hasEarlier = () => hasRule("rb_accepted_slot_overlap");
const NARROWER = "rab_local_booking_no_overlap";
const hasRepair = () => hasRule(NARROWER);

type Json = Record<string, any>;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);

// ── One structure: a copy of the database with the routes in front of it ─────

let pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
const signedIn: Record<string, string> = {};
const realFetch = globalThis.fetch, realHttps = https.request;
const urlOf = (name: string) => pressedPostgresConnection(LOCAL_DB_URL, name);
const onServer = (sql: string) => { useDatabase(urlOf("postgres")); exec(sql); };

const engine: BridgeEngine = {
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
};

async function open(copy: string, prepare: () => void): Promise<void> {
  onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
  onServer(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}"`);
  useDatabase(urlOf(copy));
  exec(`INSERT INTO feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;
    INSERT INTO rent_buddy_city_rollouts(city,status) SELECT '${MARKET}','public_mvp' WHERE NOT EXISTS (SELECT FROM rent_buddy_city_rollouts WHERE city='${MARKET}')`);
  prepare();
  exec(HELD);
  pool = new pg.Pool({ connectionString: urlOf(copy), max: 8 });
  bridge = makeBridge(engine, { url: "https://buddy-slots.invalid", tokens: () => signedIn });
  globalThis.fetch = (() => Promise.reject(new Error("no other computer"))) as typeof fetch;
  https.request = (() => { throw new Error("no other computer"); }) as any;
  _setTestServiceClient(bridge.client);
  const { default: api } = await import("../../routes/rentABuddy.js");
  const app = express();
  app.use(express.json(), (req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", api);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rent-a-buddy`;
}
async function close(copy: string): Promise<void> {
  server?.closeAllConnections();
  if (server) await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  globalThis.fetch = realFetch;
  https.request = realHttps;
  await pool?.end();
  try { onServer(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`); } finally { useDatabase(null); }
}

async function call(who: string, path: string, body: unknown): Promise<{ status: number; body: Json }> {
  const res = await realFetch(origin + path, { method: "POST", headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Json };
}

// ── Appointments, as the app makes them ──────────────────────────────────────
const YEAR = (() => { for (let y = new Date().getUTCFullYear() + 1; ; y++) if (new Date(Date.UTC(y, 0, 1)).getUTCDay() === 2 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() === 2) return y; })(); // the next year in which the clocks change on the days named here: 1 January is a Tuesday, and there is no 29 February
const MARKET = "Miami", SERVICE = "city", NEW_YORK = "America/New_York";
/** The clocks of New York go back on this day: 1:30 comes at 05:30 and at 06:30 UTC. In spring 2:00 to 3:00 is left out. */
const FALL = `${YEAR}-11-03`, SPRING = `${YEAR}-03-10`;

function person(): string {
  const id = seedUser("slots");
  signedIn[id] = id;
  exec(`UPDATE profiles SET verification_level='id_verified',date_of_birth='1990-01-01',phone_verified_at=now() WHERE id='${id}';
    INSERT INTO identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES('${id}','stripe','live','verified',true)`);
  return id;
}
interface Buddy { user: string; id: string }
function buddy(o: { setup?: number; turnaround?: number } = {}): Buddy {
  const b = { user: person(), id: randomUUID() };
  const facts = { market: MARKET, services: [SERVICE], account_ok: true, market_open: true, verified: true, transport: { clearances: [], seats: {} } };
  exec(`INSERT INTO rent_buddy_profiles(id,user_id,city,country,buddy_level,status,verified,admin_status,hourly_rate_usd,risk_hold,rab_setup_seconds,rab_turnover_seconds,buffer_minutes)
      VALUES('${b.id}','${b.user}','${MARKET}','US','standard','active',true,'active',40,false,${o.setup ?? 0},${o.turnaround ?? 0},0);
    WITH party AS (INSERT INTO payment_parties(kind,profile_id) VALUES('user','${b.user}') RETURNING id)
      INSERT INTO rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,livemode)
      SELECT id,'stripe','acct_${b.id.slice(0, 8)}','US','USD','verified',true,true,false FROM party;
    SET ROLE service_role; SELECT rab_publish_provider('${b.id}',1,1,${Date.UTC(YEAR + 1, 0, 1) / 1000},${jsonLiteral(facts)}); RESET ROLE`);
  return b;
}

interface Slot { day?: string; at: string; fold?: 0 | 1; zone?: string; hours?: number }
interface Offer { traveler: string; id: string }
const answer = (who: string, offer: string, b: Buddy, action: "accept" | "confirm") =>
  call(who, `/bookings/${offer}/appointment-actions`, { action, actionKey: randomUUID(), buddyId: b.id, quoteVersion: 1, generation: 0 });
/** A new traveler asks for the slot and the Buddy accepts. Null when the Buddy is not offered for it. */
async function offered(b: Buddy, s: Slot): Promise<Offer | null> {
  const { day = FALL, at, fold, zone = NEW_YORK, hours = 1 } = s;
  const traveler = person(), instant = civilAppointment(day, at, zone, fold);
  assert.ok(instant, `${day} ${at} ${zone}`);
  const start = Date.parse(instant) / 1000, seconds = hours * 3600, minor = hours * 4000;
  const terms = appointmentTerms.parse({ market: MARKET, service: SERVICE, place_id: "fixture-place", start, end: start + seconds, party: 1, radius_m: 5000, currency: "USD", required: {}, preferred: {} });
  const digest = requestDigest(terms), candidate = { id: b.id, time_zone: zone, place_label: "Station", market: MARKET, services: [SERVICE], place_id: "fixture-place", market_open: true, account_ok: true,
    pair_ok: true, verified: true, covers_place: true, capacity: 1, distance_m: 100, availability_layers: [[[start - 7200, start + seconds + 7200]]], busy: [], quote_minor: minor, currency: "USD" };
  exec(`SET ROLE service_role; SELECT rab_ingest_inventory('${traveler}','${digest}',1,1,${start},${jsonLiteral(terms)},${jsonLiteral([candidate])})`);
  const proof = await appointmentProof(bridge.client, traveler, digest, b.id);
  if (!proof) return null;
  const made = await call(traveler, "/bookings", { buddyId: b.id, bookingDate: day, startTime: at, timeZone: zone, fold, durationH: hours, groupSize: 1, city: MARKET, category: SERVICE,
    meetupLocation: "Station", reviewedTotalMinor: minor, openKey: randomUUID(), appointmentProtocol: 1, sourceVersion: proof.sourceVersion, termsDigest: digest, placeId: "fixture-place" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.booking.id as string, accepted = await answer(b.user, id, b, "accept");
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  return { traveler, id };
}
const confirm = (b: Buddy, o: Offer) => answer(o.traveler, o.id, b, "confirm");
const statusOf = (id: string) => scalar(`SELECT status FROM rent_buddy_bookings WHERE id='${id}'`);
/** Both slots are asked for, accepted and confirmed one after the other. */
async function bothStand(what: string, first: Slot, second: Slot, b = buddy()): Promise<void> {
  for (const [n, s] of [first, second].entries()) {
    const o = await offered(b, s);
    assert.ok(o, `${what}: appointment ${n + 1} is not offered`);
    const r = await confirm(b, o);
    assert.deepEqual([r.status, r.body.error ?? "ok", statusOf(o.id)], [200, "ok", "scheduled"], `${what}: appointment ${n + 1}`);
  }
}

// ── The rules by themselves ──────────────────────────────────────────────────

/** `zone` and `utc`: a reviewed quote. `day` and `at`: a booking that knows only its local time, or only its day.
 *  All four: an instant without a reviewed quote, which nothing ties to the local time. */
interface Held { zone?: string; utc?: number; day?: string; at?: string | null; h: number; before?: number; after?: number; status?: string }
const loose = (r: Held) => r.utc !== undefined && r.day !== undefined;
/** test_slots(jobs): each job is a list of rows for a Buddy of its own. The answer: 'all', or "<which row>: <the rule that refused it>". */
const HELD = `CREATE FUNCTION public.test_slots(jobs jsonb) RETURNS text[] LANGUAGE plpgsql SET session_replication_role=replica AS $f$
  DECLARE job jsonb; r jsonb; out text[]:='{}'; who uuid; n int; rule text; at timestamptz; BEGIN
    FOR job IN SELECT jsonb_array_elements(jobs) LOOP
      who:=gen_random_uuid(); n:=0; rule:=NULL;
      BEGIN
        FOR r IN SELECT jsonb_array_elements(job) LOOP
          n:=n+1; at:=to_timestamp((r->>'utc')::bigint);
          INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,status,rab_starts_at,rab_zone,rab_quote_version,rab_buffer_before_s,rab_buffer_after_s)
            VALUES(who,who,'x','x',coalesce((r->>'day')::date,(at AT TIME ZONE (r->>'zone'))::date),CASE WHEN r?'day' THEN (r->>'at')::time ELSE (at AT TIME ZONE (r->>'zone'))::time END,(r->>'h')::numeric,
              coalesce(r->>'status','scheduled')::public.rent_buddy_booking_status,at,r->>'zone',CASE WHEN at IS NOT NULL AND NOT r?'day' THEN 1 END,coalesce((r->>'before')::int,0),coalesce((r->>'after')::int,0));
        END LOOP;
        RAISE EXCEPTION USING ERRCODE='ZZ001';
      EXCEPTION WHEN exclusion_violation THEN GET STACKED DIAGNOSTICS rule=CONSTRAINT_NAME; WHEN SQLSTATE 'ZZ001' THEN NULL; END;
      out:=out||coalesce(n||': '||rule,'all');
    END LOOP; RETURN out;
  END $f$`;
const held = (jobs: Held[][]): string[] => JSON.parse(exec(`SELECT to_json(test_slots(${jsonLiteral(jobs)}))`)[0]!);
/** What the rules say to the second of two rows, in both orders. */
function pair(what: string, a: Held, b: Held, expected: "stand" | RegExp): void {
  for (const [order, said] of held([[a, b], [b, a]]).entries()) {
    if (expected === "stand") assert.equal(said, "all", `${what}, order ${order + 1}`);
    else assert.match(said, expected, `${what}, order ${order + 1}`);
  }
}
const utc = (iso: string) => Date.parse(iso) / 1000;
const REFUSED = /^2: r/;

const ACTIVE = ["confirmed", "in_progress", "scheduled"];
// The random pairs lie around changes of the clock, in seven zones, one of which changes by half an hour.
const ZONES: Array<[string, string]> = [[NEW_YORK, "2027-11-07T06:00:00Z"], [NEW_YORK, "2027-03-14T07:00:00Z"], ["Europe/Paris", "2027-10-31T01:00:00Z"], ["Australia/Lord_Howe", "2027-04-03T15:00:00Z"],
  ["America/Los_Angeles", "2027-11-07T09:00:00Z"], ["Asia/Kolkata", "2027-11-07T06:00:00Z"], ["UTC", "2027-11-07T06:00:00Z"]];
function random(seed: number) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function randomPairs(n: number): Held[][] {
  const next = random(4468), pick = <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
  return Array.from({ length: n }, () => {
    const change = utc(pick(ZONES)[1]);
    return [0, 1].map((): Held => {
      const o = { h: pick([0.1, 0.5, 1, 1, 1, 1.5, 2, 3, 26]), before: pick([0, 0, 0, 600, 3600]), after: pick([0, 0, 0, 600, 3600]), status: pick(ACTIVE) };
      const at = change + (Math.floor(next() * 49) - 24) * 600;
      if (next() < 0.6) return { ...o, zone: pick(ZONES)[0], utc: at };
      const instant = next() < 0.4 ? { zone: pick(ZONES)[0], utc: change + (Math.floor(next() * 49) - 24) * 600 } : {};
      const [day, clock] = new Date((at - pick([0, 4, 5]) * 3600) * 1000).toISOString().split("T") as [string, string];
      return { ...o, ...instant, day, at: next() < 0.2 ? null : clock.slice(0, 8) };
    });
  });
}
const localOf = (r: Held) => r.utc !== undefined && !loose(r) ? r.utc + tzOffsetMinutes(r.zone!, new Date(r.utc * 1000)) * 60 : utc(`${r.day}T${r.at ?? "00:00:00"}Z`);
const meet = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];
const wide = (r: Held, start: number, hours = r.h): [number, number] => [start - r.before!, start + hours * 3600 + r.after!];
const localWide = (r: Held) => wide(r, localOf(r), r.at === null ? Math.max(r.h, 24) : r.h);
/** What each design ought to say, worked out here and not by the database. */
const earlierSays = ([a, b]: Held[]) => meet([localOf(a!), localOf(a!) + a!.h * 3600], [localOf(b!), localOf(b!) + b!.h * 3600]);
const newerSays = ([a, b]: Held[]) => a!.utc !== undefined && b!.utc !== undefined
  ? meet(wide(a!, a!.utc), wide(b!, b!.utc)) || ((loose(a!) || loose(b!)) && earlierSays([a!, b!])) : meet(localWide(a!), localWide(b!));

// ── The checks ───────────────────────────────────────────────────────────────

interface Check { name: string; /** What the earlier rule does here before 4468. */ fault?: RegExp; run: () => Promise<void> | void }
const CONFLICT = /schedule_conflict/;

const CHECKS: Check[] = [
  { name: "both 1:30 of the night the clocks go back in New York can be booked, in either order", fault: CONFLICT, async run() {
    assert.deepEqual([0, 1].map((fold) => civilAppointment(FALL, "01:30", NEW_YORK, fold as 0 | 1)), [`${FALL}T05:30:00.000Z`, `${FALL}T06:30:00.000Z`]);
    await bothStand("first, then second", { at: "01:30", fold: 0 }, { at: "01:30", fold: 1 });
    await bothStand("second, then first", { at: "01:30", fold: 1 }, { at: "01:30", fold: 0 });
  } },
  { name: "the repeated hour of Paris, and the repeated half hour of Lord Howe Island", fault: CONFLICT, async run() {
    await bothStand("Paris", { day: `${YEAR}-10-27`, at: "02:30", fold: 0, zone: "Europe/Paris" }, { day: `${YEAR}-10-27`, at: "02:30", fold: 1, zone: "Europe/Paris" });
    const [one, two] = ([0, 1] as const).map((fold): Slot => ({ day: `${YEAR}-04-07`, at: "01:30", fold, zone: "Australia/Lord_Howe", hours: 0.5 }));
    await bothStand("Lord Howe", one!, two!);
    const b = buddy(), first = await offered(b, { ...one!, hours: 1 });
    assert.equal((await confirm(b, first!)).status, 200);
    assert.equal(await offered(b, two!), null, "a whole hour from the first 1:30 lasts into the second");
  } },
  { name: "the same clock time in two zones is two different times", fault: CONFLICT, async run() {
    await bothStand("New York, then Chicago", { day: `${YEAR}-05-01`, at: "10:00" }, { day: `${YEAR}-05-01`, at: "10:00", zone: "America/Chicago" });
  } },
  { name: "the hour that spring leaves out cannot be booked, and around it the instants count", async run() {
    assert.equal(civilAppointment(SPRING, "02:30", NEW_YORK), null);
    const b = buddy(), first = await offered(b, { day: SPRING, at: "01:30" });
    const asked = await call(person(), "/bookings", { buddyId: b.id, bookingDate: SPRING, startTime: "02:30", timeZone: NEW_YORK, durationH: 1, groupSize: 1, city: MARKET, category: SERVICE,
      meetupLocation: "Station", reviewedTotalMinor: 4000, openKey: randomUUID(), appointmentProtocol: 1, sourceVersion: 1, termsDigest: "a".repeat(64), placeId: "fixture-place" });
    assert.deepEqual([asked.status, asked.body.error], [409, "invalid_appointment_time"]);
    assert.equal((await confirm(b, first!)).status, 200);
    assert.equal(await offered(b, { day: SPRING, at: "03:00" }), null, "1:30 for an hour lasts until 3:30");
    const next = await offered(b, { day: SPRING, at: "03:30" });
    assert.equal((await confirm(b, next!)).status, 200, "and there the next one begins");
    // Past the offer, the table itself: by the clock on the wall the two would be apart.
    pair("1:30 and 3:00 in spring", { zone: NEW_YORK, utc: utc(`${SPRING}T06:30Z`), h: 1 }, { zone: NEW_YORK, utc: utc(`${SPRING}T07:00Z`), h: 1 }, /rab_exact_booking_no_overlap/);
  } },
  { name: "ordinary appointments one after the other stand, and one that overlaps or needs the turnaround is not offered", async run() {
    const day = `${YEAR}-05-01`, b = buddy();
    await bothStand("10:00 and 11:00", { day, at: "10:00" }, { day, at: "11:00" }, b);
    assert.equal(await offered(b, { day, at: "11:30" }), null);
    const slow = buddy({ turnaround: 600 }), first = await offered(slow, { day, at: "10:00" });
    assert.equal((await confirm(slow, first!)).status, 200);
    assert.equal(await offered(slow, { day, at: "11:00" }), null, "ten minutes are missing");
    const later = await offered(slow, { day, at: "11:10" });
    assert.equal((await confirm(slow, later!)).status, 200);
    const fall = buddy({ turnaround: 600 }), one = await offered(fall, { at: "01:30", fold: 0 });
    assert.equal((await confirm(fall, one!)).status, 200);
    assert.equal(await offered(fall, { at: "01:30", fold: 1 }), null, "also in the repeated hour");
  } },
  { name: "of two overlapping appointments that are confirmed at the same moment exactly one stands", async run() {
    for (const [what, first, second] of [["an ordinary day", { day: `${YEAR}-05-01`, at: "10:00" }, { day: `${YEAR}-05-01`, at: "10:30" }],
      ["the repeated hour", { at: "01:30", fold: 0 }, { at: "01:15", fold: 1 }], ["the same slot", { at: "01:30", fold: 1 }, { at: "01:30", fold: 1 }]] as Array<[string, Slot, Slot]>) {
      const b = buddy(), offers = [(await offered(b, first))!, (await offered(b, second))!];
      const said = await Promise.all(offers.map((o) => confirm(b, o)));
      assert.deepEqual(said.map((r) => r.status).sort(), [200, 409], `${what}: ${JSON.stringify(said.map((r) => r.body))}`);
      assert.deepEqual(offers.map((o) => statusOf(o.id)).sort(), ["requested", "scheduled"], what);
    }
  } },
  { name: "of two that only touch, confirmed at the same moment, both stand", async run() {
    const b = buddy(), offers = [(await offered(b, { day: `${YEAR}-05-01`, at: "10:00" }))!, (await offered(b, { day: `${YEAR}-05-01`, at: "11:00" }))!];
    assert.deepEqual((await Promise.all(offers.map((o) => confirm(b, o)))).map((r) => r.status), [200, 200]);
  } },
  { name: "both appointments of the repeated hour, confirmed at the same moment, stand", fault: CONFLICT, async run() {
    const b = buddy(), offers = [(await offered(b, { at: "01:30", fold: 0 }))!, (await offered(b, { at: "01:30", fold: 1 }))!];
    const said = await Promise.all(offers.map((o) => confirm(b, o)));
    assert.deepEqual(said.map((r) => r.body.error ?? r.status), [200, 200]);
  } },

  { name: "at the write: exact appointments by their instants, with setup and turnaround", fault: /rb_accepted_slot_overlap/, run() {
    const one = { zone: NEW_YORK, utc: utc("2027-11-07T05:30Z"), h: 1 }, two = { ...one, utc: utc("2027-11-07T06:30Z") };
    pair("the repeated hour", one, two, "stand");
    pair("the first lasts too long", { ...one, h: 1.1 }, two, REFUSED);
    pair("the second begins too early", one, { ...two, utc: two.utc - 60 }, REFUSED);
    pair("the first needs a turnaround", { ...one, after: 600 }, two, REFUSED);
    pair("the second needs a setup", one, { ...two, before: 600 }, REFUSED);
    pair("the turnaround fits", { ...one, after: 600 }, { ...two, utc: two.utc + 600 }, "stand");
    pair("one instant in two zones", { zone: "UTC", utc: one.utc, h: 1 }, one, /rab_exact_booking_no_overlap/);
  } },
  { name: "at the write: bookings that know only their local time, alone and beside exact ones", run() {
    const day = "2027-05-01", exact = { zone: NEW_YORK, utc: utc(`${day}T14:00Z`), h: 1 }; // 10:00 to 11:00
    for (const [what, other] of [["exact", exact], ["local", { day, at: "10:00", h: 1 }]] as Array<[string, Held]>) {
      pair(`${what}, at the same time`, other, { day, at: "10:00", h: 1 }, REFUSED);
      pair(`${what}, half an hour in`, other, { day, at: "10:30", h: 1 }, REFUSED);
      pair(`${what}, around it`, other, { day, at: "09:00", h: 5 }, REFUSED);
      pair(`${what}, right after it`, other, { day, at: "11:00", h: 1 }, "stand");
      pair(`${what}, right before it`, other, { day, at: "09:00", h: 1 }, "stand");
      pair(`${what}, right after it with a turnaround`, { ...other, after: 1 }, { day, at: "11:00", h: 1 }, REFUSED);
      pair(`${what}, right after it with a setup`, other, { day, at: "11:00", h: 1, before: 1 }, REFUSED);
      pair(`${what}, without a time on that day`, other, { day, at: null, h: 1 }, REFUSED);
      pair(`${what}, without a time on the day before`, other, { day: "2027-04-30", at: null, h: 1 }, "stand");
      pair(`${what}, without a time for 40 hours from the day before`, other, { day: "2027-04-30", at: null, h: 40 }, REFUSED);
    }
    pair("two without a time on one day", { day, at: null, h: 1 }, { day, at: null, h: 1 }, REFUSED);
    pair("two without a time on two days", { day, at: null, h: 1 }, { day: "2027-05-02", at: null, h: 1 }, "stand");
    // Nobody can tell which 1:30 a local time means, so it keeps both of them.
    const local = { day: "2027-11-07", at: "01:30:00", h: 1 };
    for (const at of ["05:30", "06:30"]) pair(`a local 1:30 beside the exact one at ${at}`, local, { zone: NEW_YORK, utc: utc(`2027-11-07T${at}Z`), h: 1 }, REFUSED);
    pair("two local 1:30", local, local, REFUSED);
  } },
  { name: "scheduled, confirmed and in_progress hold their hours and no other status does", run() {
    const statuses = exec("SELECT unnest(enum_range(NULL::rent_buddy_booking_status))"), slot = { zone: NEW_YORK, utc: utc("2027-11-07T05:30Z"), h: 1 }, local = { day: "2027-05-01", at: "10:00", h: 1 };
    assert.ok(statuses.length > 10);
    for (const base of [slot, local]) {
      const said = held(statuses.map((status) => [{ ...base, status }, base]));
      assert.deepEqual(statuses.filter((_, i) => said[i] !== "all").sort(), ACTIVE);
    }
    // An instant without a quote beside a quote, at one clock time on two days: none of the three of 4202 looks at that.
    const odd: Held = { day: "2027-05-01", at: "10:00", zone: NEW_YORK, utc: utc("2027-05-03T14:00Z"), h: 1 }, quote: Held = { zone: NEW_YORK, utc: utc("2027-05-01T14:00Z"), h: 1 };
    const only = hasRepair() ? NARROWER : "rb_accepted_slot_overlap";
    for (const [one, other] of [[odd, quote], [quote, odd]] as Array<[Held, Held]>) for (const beside of ACTIVE) {
      const row = { ...other, status: beside }, said = held(statuses.flatMap((status) => [[{ ...one, status }, row], [row, { ...one, status }]]));
      assert.deepEqual(said, statuses.flatMap((status) => Array(2).fill(ACTIVE.includes(status) ? `2: ${only}` : "all")), `beside ${beside}`);
    }
  } },
  { name: "requests without a quote: two answers at the same moment, a cancelled one, and the return of a booking", async run() {
    const b = buddy(), traveler = person(), request = (at: string, status = "requested") => {
      const id = randomUUID();
      exec(`INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,expires_at)
        VALUES('${id}','${b.id}','${traveler}','${MARKET}','${SERVICE}','${YEAR}-05-01','${at}',1,1,40,0,40,'${status}',now()+interval '1 day')`);
      return id;
    };
    const schedule = (id: string) => pool.query(`UPDATE rent_buddy_bookings SET status='scheduled' WHERE id='${id}'`).then(() => "ok", (e) => e.code as string);
    const overlapping = [request("10:00"), request("10:30")];
    assert.deepEqual((await Promise.all(overlapping.map(schedule))).sort(), ["23P01", "ok"]);
    const apart = [request("12:00"), request("13:00")];
    assert.deepEqual(await Promise.all(apart.map(schedule)), ["ok", "ok"]);
    const again = request("12:30");
    assert.equal(await schedule(again), "23P01");
    exec(`UPDATE rent_buddy_bookings SET status='cancelled_by_traveler' WHERE id IN ('${apart.join("','")}')`);
    assert.equal(await schedule(again), "ok", "a cancelled booking holds nothing");
    assert.equal(await schedule(apart[0]!), "23P01", "and does not come back over it");
  } },
  { name: "at the write: an instant without a reviewed quote keeps its local time as well, against every other booking", run() {
    const day = "2027-05-01", h = 1, odd: Held = { day, at: "10:00", zone: NEW_YORK, utc: utc("2027-05-03T14:00Z"), h };
    const others: Array<[string, Held, Held]> = [
      ["a quote", { zone: NEW_YORK, utc: utc(`${day}T14:30Z`), h }, { zone: NEW_YORK, utc: utc(`${day}T15:00Z`), h }],
      ["a local one", { day, at: "10:30", h }, { day, at: "11:00", h }],
      ["another such one", { ...odd, at: "10:30", utc: utc("2027-05-05T14:00Z") }, { ...odd, at: "11:00", utc: utc("2027-05-05T14:00Z") }]];
    for (const [what, overlaps, touches] of others) {
      pair(`${what}, half an hour in`, odd, overlaps, REFUSED);
      pair(`${what}, right after it`, odd, touches, "stand");
    }
    pair("the same instant at another local time", odd, { ...odd, at: "15:00" }, REFUSED);
    pair("a quote at its instant", odd, { zone: NEW_YORK, utc: odd.utc!, h }, REFUSED);
  } },
  { name: "3000 random pairs around the changes of the clock: every refusal of the earlier rule that is lost was wrong", fault: /rb_accepted_slot_overlap/, run() {
    const pairs = randomPairs(3000), said = held(pairs);
    let lost = 0, gained = 0;
    for (const [i, p] of pairs.entries()) {
      const what = `${JSON.stringify(p)}: ${said[i]}`, was = earlierSays(p), is = newerSays(p);
      assert.equal(said[i] !== "all", is, what);
      if (is && !was) gained++;
      if (!was || is) continue;
      lost++;
      const [a, b] = p as [Held, Held];
      assert.ok(a.utc !== undefined && b.utc !== undefined && !loose(a) && !loose(b), `not two reviewed quotes: ${what}`);
      assert.ok(a.utc + a.h * 3600 <= b.utc || b.utc + b.h * 3600 <= a.utc, `they do overlap: ${what}`);
      assert.notEqual(localOf(a) - a.utc, localOf(b) - b.utc, `the clocks agree: ${what}`);
    }
    assert.ok(lost > 50 && gained > 50 && said.filter((s) => s === "all").length > 500, `the pairs prove too little: ${lost} lost, ${gained} gained`);
  } },
];
function all(checks: Check[]): void { for (const c of checks) it(c.name, c.run); }

/** Everything about the table that either file could touch. */
const catalog = () => JSON.stringify([
  rows(`SELECT conname,convalidated,pg_get_constraintdef(oid) AS def,obj_description(oid,'pg_constraint') AS note FROM pg_constraint WHERE conrelid='${TABLE}'::regclass ORDER BY 1`),
  rows(`SELECT tgname,tgenabled,pg_get_triggerdef(oid) AS def,obj_description(oid,'pg_trigger') AS note FROM pg_trigger WHERE tgrelid='${TABLE}'::regclass AND NOT tgisinternal ORDER BY 1`),
  rows("SELECT p.oid::regprocedure::text AS f,md5(prosrc) AS text,proacl::text AS acl FROM pg_proc p WHERE pronamespace='public'::regnamespace AND proname ~ '^(rab_|rb_)' ORDER BY 1"),
  rows(`SELECT indexrelid::regclass::text AS i,pg_get_indexdef(indexrelid) AS def,indisvalid FROM pg_index WHERE indrelid='${TABLE}'::regclass ORDER BY 1`)], null, 1);
const data = () => scalar(`SELECT count(*)||coalesce(md5(string_agg(b::text,'' ORDER BY id)),'') FROM ${TABLE} b`);
const wipe = () => exec("SET session_replication_role=replica; DELETE FROM rab_trip_projections; DELETE FROM rent_buddy_bookings");
const seeded = (r: Held, who: string) => exec(`SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,status,rab_starts_at,rab_zone,rab_quote_version)
  SELECT '${who}','${who}','x','x',(t AT TIME ZONE '${r.zone}')::date,(t AT TIME ZONE '${r.zone}')::time,${r.h},'scheduled',t,'${r.zone}',1 FROM to_timestamp(${r.utc}) t`, { single: true });
/** The file starts while somebody else holds a row that is not committed yet. They commit once the file waits for the table. */
async function meanwhile(row: string, sql: string): Promise<string> {
  const other = await pool.connect(), c = await pool.connect();
  try {
    await other.query(`BEGIN; ${row}`);
    const said = c.query(sql).then(() => "went through", (e: Error) => e.message);
    for (let i = 0; ; i++) {
      const waits = (await pool.query("SELECT wait_event_type='Lock' AS yes FROM pg_stat_activity WHERE pid=$1", [(c as any).processID])).rows[0]?.yes;
      if (waits) break;
      assert.ok(i < 500, "the file never waited for the open transaction");
      await new Promise((ok) => setTimeout(ok, 5));
    }
    await other.query("COMMIT");
    return await said;
  } finally { await other.query("ROLLBACK"); await c.query("ROLLBACK"); other.release(); c.release(); }
}
const COPY = `rab_slots_${process.pid}`;

describe("the hours of a Buddy as this database was migrated, with 4468", { skip }, () => {
  before(() => open(`${COPY}_a`, () => { if (!hasRepair()) exec(REPAIR); }));
  after(() => close(`${COPY}_a`));
  beforeEach(() => _resetRateLimit());
  all(CHECKS);
  it("a second run changes nothing; the rollback takes only the narrower rule away, and 4468 can be applied again", () => {
    const installed = catalog(), kept = data();
    exec(REPAIR);
    assert.deepEqual([catalog(), data()], [installed, kept]);
    const had = scalar(`SELECT obj_description(oid,'pg_constraint') FROM pg_constraint WHERE conname='${NARROWER}' AND conrelid='${TABLE}'::regclass`);
    if (had) wipe();
    const now = data();
    exec(BACK);
    assert.deepEqual([hasRepair(), hasEarlier(), ...NEWER.map(hasRule)], [false, Boolean(had), true, true, true]);
    assert.match(psql(BACK).stderr, /4468 is not installed/);
    exec(REPAIR);
    assert.deepEqual([catalog(), data()], [installed, now]);
  });
});

describe("the hours of a Buddy on a database that carries the earlier rule", { skip }, () => {
  let was: string;
  before(() => open(`${COPY}_b`, () => {
    wipe();
    if (hasRepair()) exec(BACK);
    if (!hasEarlier()) exec(EARLIER);
  }));
  after(() => close(`${COPY}_b`));
  beforeEach(() => _resetRateLimit());

  describe("before 4468", () => {
    for (const c of CHECKS) {
      if (c.fault) it(`fails: ${c.name}`, () => assert.rejects(async () => c.run(), (e: Error) => { assert.match(e.message, c.fault!); return true; }));
      else it(c.name, c.run);
    }
    it("the random pairs, by both designs together: the earlier rule adds only refusals the newer three do not give", () => {
      const pairs = randomPairs(3000);
      assert.deepEqual(held(pairs).map((s) => s !== "all"), pairs.map((p) => earlierSays(p) || newerSays(p)));
    });
  });

  describe("4468 looks before it retires", () => {
    before(() => { wipe(); was = catalog(); });
    /** `change` and then the file in one transaction. Whatever the file says, nothing stays. */
    const tried = (change: string) => psql(`BEGIN; ${change};\n${REPAIR.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "ROLLBACK;")}`);
    const refuses = (change: string, why: RegExp) => {
      const r = tried(change);
      assert.match(r.stderr, why);
      assert.equal(catalog(), was);
    };
    it("each of the three newer rules must be there with its own definition, and so must what they rest on", () => {
      for (const rule of NEWER) {
        refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT ${rule}`, new RegExp(`4468\\): ${rule} is not the rule this file knows \\(found none`));
        refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT ${rule}, ADD CONSTRAINT ${rule} EXCLUDE USING gist (id WITH =)`, new RegExp(`4468\\): ${rule} is not the rule this file knows \\(found EXCLUDE`));
      }
      refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT rab_active_positive_duration`, /rab_active_positive_duration is not the rule/);
      refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT rab_active_positive_duration, ADD CONSTRAINT rab_active_positive_duration CHECK (status NOT IN ('scheduled','confirmed','in_progress') OR duration_h > 0) NOT VALID`, /rab_active_positive_duration is not the rule/);
      refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT rent_buddy_bookings_rab_buffer_after_s_check`, /rab_buffer_after_s_check is not the rule/);
      refuses("UPDATE pg_index SET indisvalid=false WHERE indexrelid='public.rab_exact_booking_no_overlap'::regclass", /rab_exact_booking_no_overlap is not the rule this file knows \(found one that is not valid/);
      for (const guard of ["rab_apply_quote_guard", "rab_lock_active_schedule"]) refuses(`ALTER TABLE ${TABLE} DISABLE TRIGGER ${guard}`, /must be switched on/);
    });
    /** A function with one piece of its text exchanged. */
    const patched = (name: string, from: string, to: string) => {
      const def = scalar(`SELECT to_json(pg_get_functiondef('public.${name}'::regproc))::text`)!, text = JSON.parse(def) as string;
      assert.ok(text.includes(from), `${name}: ${from}`);
      return text.replace(from, to);
    };
    it("the functions that tie a quote to its instant and give a booking its buffers must have their known texts", () => {
      for (const [name, from, to] of [["rab_apply_quote_guard", "NEW.rab_starts_at AT TIME ZONE NEW.rab_zone <> NEW.booking_date+NEW.start_time", "false"],
        ["rab_apply_quote_guard", "NEW.booking_date,NEW.start_time,NEW.duration_h", "OLD.booking_date,OLD.start_time,NEW.duration_h"],
        ["rab_lock_active_schedule", "SELECT rab_setup_seconds", "SELECT 0"],
        // The guard lets a change pass when these two say that it only takes a person out.
        ["booking_loses_person", "{notes,", "{notes,start_time,"], ["row_only_loses_person", "becomes) c WHERE", "becomes) c WHERE c.key<>'start_time' AND"]] as const)
        refuses(patched(name, from, to), new RegExp(`4468\\): ${name} does not have a text this file knows`));
      refuses("ALTER FUNCTION public.rab_apply_quote_guard() RENAME TO rab_apply_quote_guard_2", /install 4200 and 4202 first/);
    });
    it("a trigger of the same name that asks at another moment, only sometimes or another function is refused", () => {
      const other = (name: string, rest: string) => `DROP TRIGGER ${name} ON ${TABLE}; CREATE TRIGGER ${name} ${rest}`;
      for (const name of ["rab_apply_quote_guard", "rab_lock_active_schedule"]) for (const rest of [
        `BEFORE UPDATE OF notes ON ${TABLE} FOR EACH ROW EXECUTE FUNCTION public.${name}()`,
        `BEFORE INSERT OR UPDATE ON ${TABLE} FOR EACH ROW WHEN (false) EXECUTE FUNCTION public.${name}()`,
        `BEFORE INSERT OR UPDATE ON ${TABLE} FOR EACH ROW EXECUTE FUNCTION public.rab_plan_guard()`])
        refuses(other(name, rest), new RegExp(`4468\\): ${name} is not the trigger this file knows \\(found BEFORE `));
      // Printed alike, because this search path shows the other one first.
      refuses(`CREATE SCHEMA elsewhere; CREATE FUNCTION elsewhere.rab_apply_quote_guard() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'; SET LOCAL search_path=elsewhere,public;
        ${other("rab_apply_quote_guard", `BEFORE INSERT OR UPDATE ON ${TABLE} FOR EACH ROW EXECUTE FUNCTION elsewhere.rab_apply_quote_guard()`)}`, /rab_apply_quote_guard is not the trigger this file knows/);
      refuses(`DROP TRIGGER rab_apply_quote_guard ON ${TABLE}`, /rab_apply_quote_guard and rab_lock_active_schedule must be switched on/);
    });
    it("the earlier texts of the guard, from 4202 and 4259, tie the local time as well and are accepted", () => {
      for (const source of ["4202_rab_quote_consent.sql", "4259_rab_buddy_quote_revisions.sql"]) {
        const [text] = file(`../../migrations/${source}`).match(/CREATE (OR REPLACE )?FUNCTION public\.rab_apply_quote_guard\(\)[^]*?\n\$\$;/)!;
        assert.match(text, /NEW\.rab_starts_at AT TIME ZONE NEW\.rab_zone <> NEW\.booking_date\+NEW\.start_time/);
        const r = tried(text.replace(/^CREATE (OR REPLACE )?/, "CREATE OR REPLACE "));
        assert.deepEqual([r.status, catalog()], [0, was], `${source}: ${r.stderr}`);
      }
    });
    it("its own check at the end says so while the earlier rule still stands", () => {
      const [check] = REPAIR.match(/DO \$post\$[^]*?\n\$post\$;/) ?? [];
      assert.ok(check, "4468 has a check at its end");
      assert.match(psql(check).stderr, /POSTCONDITION FAILED \(4468\)/);
    });
    it("a row that somebody else commits while it waits for the table is looked at too", async () => {
      const said = await meanwhile(`SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,status,rab_starts_at,rab_zone,rab_quote_version)
        VALUES(gen_random_uuid(),gen_random_uuid(),'x','x','2027-05-01','11:00',1,'confirmed','2027-05-01T14:00Z','${NEW_YORK}',1)`, REPAIR);
      try { assert.match(said, /PRECONDITION FAILED \(4468\): the local time of 1 active quoted booking/); assert.equal(catalog(), was); } finally { wipe(); }
    });
    it("an earlier rule with another definition is not touched, nor a rule of another kind under the name of the new one", () => {
      refuses(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${NARROWER} EXCLUDE USING gist (id WITH =)`, new RegExp(`${NARROWER} is not the rule this file knows`));
      refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT rb_accepted_slot_overlap, ADD CONSTRAINT rb_accepted_slot_overlap EXCLUDE USING gist (buddy_id WITH =, daterange(booking_date,booking_date,'[]') WITH &&) WHERE (status='scheduled')`,
        /rb_accepted_slot_overlap is not the rule this file knows/);
    });
    it("an active quote whose local time is not its instant stops it, and so does a pair the new rule refuses; closed ones do not", () => {
      const row = (status: string, quote: string, at: string, who = "gen_random_uuid()", day = 1) => `SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,status,rab_starts_at,rab_zone,rab_quote_version)
        VALUES(${who},gen_random_uuid(),'x','x','2027-05-01','${at}',1,'${status}','2027-05-0${day}T14:00Z','${NEW_YORK}',${quote}); SET LOCAL session_replication_role=origin`;
      refuses(row("confirmed", "1", "11:00"), /the local time of 1 active quoted booking\(s\) is not the time of their instant\. .*immutable_appointment_terms.*run this again/);
      const r = tried(`${row("completed", "1", "11:00")}; ${row("scheduled", "1", "10:00")}; ${row("scheduled", "NULL", "11:00")}`);
      assert.deepEqual([r.status, catalog()], [0, was], r.stderr);
      // Where the earlier rule never was, a pair may stand that the new one would not take.
      const who = `'${randomUUID()}'`;
      refuses(`ALTER TABLE ${TABLE} DROP CONSTRAINT rb_accepted_slot_overlap; ${row("scheduled", "NULL", "10:00", who)}; ${row("scheduled", "1", "10:00", who, 2)}`,
        /1 pair\(s\) of active bookings share clock times, and one of the two has an instant without a reviewed quote/);
    });
    it("somebody else's open transaction on the table makes it give up, without a change", async () => {
      const c = await pool.connect();
      try { await c.query("BEGIN; SELECT count(*) FROM rent_buddy_bookings"); assert.match(psql(REPAIR).stderr, /lock timeout/); } finally { await c.query("ROLLBACK"); c.release(); }
      assert.equal(catalog(), was);
    });
  });

  describe("after 4468", () => {
    before(() => { exec(REPAIR); });
    all(CHECKS);
    it("the narrower rule closes the one gap of the three: without it two bookings at one local time would stand", () => {
      const b = buddy(), traveler = person(), row = (instant: string) => `INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,total_usd,status,rab_starts_at)
        VALUES('${b.id}','${traveler}','${MARKET}','${SERVICE}','${YEAR}-05-01','10:00',1,40,'scheduled','${instant}')`;
      const both = `${row(`${YEAR}-05-01T14:00Z`)}; ${row(`${YEAR}-05-02T14:00Z`)}; SELECT 'both stand'; ROLLBACK`;
      assert.match(psql(`BEGIN; ALTER TABLE ${TABLE} DROP CONSTRAINT ${NARROWER}; ${both}`).stdout, /both stand/);
      assert.match(psql(`BEGIN; ${both}`).stderr, new RegExp(NARROWER));
    });
  });

  describe("the way back", () => {
    before(() => { wipe(); exec(REPAIR); });
    it("is exact when no two bookings share clock times, also with one appointment in the repeated hour; then forward again", () => {
      seeded({ zone: NEW_YORK, utc: utc("2027-11-07T06:30Z"), h: 1 }, randomUUID());
      const kept = data(), installed = catalog();
      exec(REPAIR);
      assert.equal(catalog(), installed, "a second run keeps the note that the rollback reads");
      exec(BACK);
      assert.deepEqual([catalog(), data()], [was, kept]);
      exec(REPAIR);
      assert.deepEqual([catalog(), data()], [installed, kept]);
    });
    it("refuses in words while two valid bookings share clock times, changes nothing, and works once one of them is over", () => {
      const who = randomUUID(), abroad = randomUUID();
      for (const at of ["05:30", "06:30"]) seeded({ zone: NEW_YORK, utc: utc(`2027-11-07T${at}Z`), h: 1 }, who);
      seeded({ zone: NEW_YORK, utc: utc("2027-05-01T14:00Z"), h: 1 }, abroad); seeded({ zone: "America/Chicago", utc: utc("2027-05-01T15:00Z"), h: 1 }, abroad);
      const kept = data(), installed = catalog(), refused = psql(BACK);
      assert.match(refused.stderr, /ROLLBACK REFUSED \(4468\): 2 pair\(s\) of active bookings share clock times and do not overlap.*Keep 4468; do not cancel a booking for this/);
      assert.doesNotMatch(refused.stderr, /could not create exclusion constraint/);
      assert.deepEqual([catalog(), data()], [installed, kept]);
      exec(REPAIR);
      assert.equal(catalog(), installed);
      exec(`SET session_replication_role=replica; UPDATE rent_buddy_bookings SET status='completed' WHERE buddy_id IN ('${who}','${abroad}') AND rab_starts_at IN ('2027-11-07T05:30Z','2027-05-01T14:00Z')`);
      exec(BACK);
      assert.equal(catalog(), was);
      exec(REPAIR);
    });
    it("sees a second appointment that somebody else commits while it waits for the table", async () => {
      wipe();
      const who = randomUUID(), installed = catalog();
      seeded({ zone: NEW_YORK, utc: utc("2027-11-07T05:30Z"), h: 1 }, who);
      const said = await meanwhile(`SET LOCAL session_replication_role=replica; INSERT INTO rent_buddy_bookings(buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,status,rab_starts_at,rab_zone,rab_quote_version)
        VALUES('${who}','${who}','x','x','2027-11-07','01:30',1,'scheduled','2027-11-07T06:30Z','${NEW_YORK}',1)`, BACK);
      assert.match(said, /ROLLBACK REFUSED \(4468\): 1 pair\(s\)/);
      assert.equal(catalog(), installed);
    });
    it("gives up after three seconds behind an open transaction, without a change", async () => {
      const installed = catalog(), c = await pool.connect();
      try { await c.query("BEGIN; SELECT count(*) FROM rent_buddy_bookings"); assert.match(psql(BACK, { timeoutMs: 20_000 }).stderr, /lock timeout/); } finally { await c.query("ROLLBACK"); c.release(); }
      assert.equal(catalog(), installed);
    });
  });
});

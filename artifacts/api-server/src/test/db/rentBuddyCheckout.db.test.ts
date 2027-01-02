/**
 * What the checkout of a Buddy booking asks for, from the request to the place where
 * it is used, against the real schema.
 *
 * "Safe Return check-in": the body the app sends goes to the real booking route, the
 * choice must be in the database, the session can change it, and when the session is
 * over the real loop must leave one notice for the traveller and none for the Buddy.
 *
 * The meeting place: it must be in the database, and both people must read it where
 * the app shows it. A request without a start time lost it until 2026-12-25.
 *
 * What is checked is always what is stored, read over a connection of its own.
 * supabase-js, the routes and PostgreSQL are real; PostgREST is postgrestSqlBridge.
 * The Rent-a-Buddy flag and the city are answered "on" for this process only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { remindOfEndedSessions } from "../../lib/rentBuddySafeReturn.js";
import { startSafeReturnScheduler, stopSafeReturnScheduler } from "../../lib/safeReturnScheduler.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, rows, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool!.connect();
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

let traveler: string, buddy: string, stranger: string, profile: string;
let bridge: Bridge, server: Server, origin: string;
const logged: string[] = [];
const MINUTE = 60_000, HOUR = 60 * MINUTE;

before(async () => {
  if (!HAVE_DB) return;
  traveler = seedUser("checkouttraveler"); buddy = seedUser("checkoutbuddy"); stranger = seedUser("checkoutstranger"); profile = randomUUID();
  exec(`SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET verification_level='id_verified',date_of_birth='1990-01-01',phone_verified_at=now() WHERE id IN ('${traveler}','${buddy}');
    INSERT INTO public.identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at)
      SELECT id,'stripe','fixture-'||id,'live','verified',true,'PT',now() FROM public.profiles WHERE id IN ('${traveler}','${buddy}');
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,hourly_rate_usd,new_buddy_max_hours)
      VALUES('${profile}','${buddy}','Synthetic Buddy','Lisbon','PT','active','active',20,4);
    WITH party AS (INSERT INTO public.payment_parties(kind,profile_id) VALUES('user','${buddy}') RETURNING id)
      INSERT INTO public.rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled,payouts_enabled,livemode)
      SELECT id,'stripe','acct_${profile.slice(0, 8)}','PT','EUR','verified',true,true,false FROM party;`, { single: true });
  bridge = makeBridge(engine, { url: "https://safe-return.invalid", tokens: () => ({ [traveler]: traveler, [buddy]: buddy, [stranger]: stranger }) });
  bridge.faults.push(({ method, target, params }) =>
    method === "GET" && target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled"
      ? { status: 200, body: [{ flag: "rent_buddy_enabled", enabled: true }] }
      : method === "GET" && target === "rent_buddy_city_rollouts" ? { status: 200, body: [{ id: profile, status: "public_mvp" }] } : null);
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error(_why: Row, text: string) { logged.push(text); }, debug() {} }; next(); });
  for (const route of ["rentABuddy", "rentABuddySpec"]) app.use("/api", (await import(`../../routes/${route}.js`)).default);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

const clear = () => exec(`SET LOCAL session_replication_role = replica;
  DELETE FROM public.rab_ending_notices WHERE booking_id IN (SELECT id FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}');
  DELETE FROM public.buddy_booking_change_requests WHERE booking_id IN (SELECT id FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}');
  DELETE FROM public.buddy_booking_events WHERE booking_id IN (SELECT id FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}');
  DELETE FROM public.rent_buddy_earnings_ledger WHERE booking_id IN (SELECT id FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}');
  DELETE FROM public.rent_buddy_emergency_contacts_snapshot WHERE user_id IN ('${traveler}','${buddy}');
  DELETE FROM public.rent_buddy_policy_flags WHERE flagged_user_id IN ('${traveler}','${buddy}');
  DELETE FROM public.rent_buddy_user_limits WHERE user_id IN ('${traveler}','${buddy}');
  DELETE FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}';
  DELETE FROM public.notifications WHERE user_id IN ('${traveler}','${buddy}');`, { single: true });

beforeEach(() => { if (HAVE_DB) { clear(); bridge.faults.length = 1; logged.length = 0; } });

after(async () => {
  if (!HAVE_DB) return;
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  clear();
  exec(`SET LOCAL session_replication_role = replica;
    DELETE FROM public.rent_buddy_payment_recipients WHERE party_id IN (SELECT id FROM public.payment_parties WHERE profile_id='${buddy}');
    DELETE FROM public.payment_parties WHERE profile_id='${buddy}';
    DELETE FROM public.identity_verifications WHERE user_id IN ('${traveler}','${buddy}');
    DELETE FROM public.rent_buddy_profiles WHERE id='${profile}';
    SET LOCAL session_replication_role = origin;
    DELETE FROM auth.users WHERE id IN ('${traveler}','${buddy}','${stranger}');`, { single: true });
  await pool!.end();
});

const tomorrow = () => new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);
async function call(who: string, method: string, path: string, body?: Row): Promise<{ status: number; body: Row }> {
  const res = await fetch(origin + path, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as Row };
}
/** What the checkout sends for a request without a start time. */
const request = (over: Row = {}) => call(traveler, "POST", "/rent-a-buddy/bookings", {
  buddyId: profile, bookingDate: tomorrow(), durationH: 2, groupSize: 1, city: "Lisbon", category: "city",
  meetupLocation: "Main square / city centre", reviewedTotalMinor: 4000, acceptSafety: false, ...over,
});
const choices = (id: string) => rows<Row>(`SELECT user_id, safe_return_enabled FROM public.rent_buddy_emergency_contacts_snapshot WHERE booking_id='${id}'`);
const bookings = () => rows<Row>(`SELECT id, status FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}'`);
const notices = () => rows<Row>(`SELECT user_id, event_type, category, priority, body, action_url, source_id FROM public.notifications WHERE event_type='safe_return.reminder' AND user_id IN ('${traveler}','${buddy}')`);
const ago = (ms: number) => `'${new Date(Date.now() - ms).toISOString()}'`;
const set = (id: string, columns: string) => exec(`SET LOCAL session_replication_role = replica; UPDATE public.rent_buddy_bookings SET ${columns} WHERE id='${id}';`, { single: true });
/** The day and the hour in Lisbon at which a booking of two hours began that is just over. */
const justOver = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" }).format(new Date(Date.now() - 2 * HOUR - 2 * MINUTE)).split(" ");
async function booked(over: Row = {}): Promise<string> {
  const r = await request({ safeReturnEnabled: true, ...over });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.booking.id;
}

describe("the choice of the checkout is stored with the booking", { skip }, () => {
  it("on: one row of the traveller, and the answer says that it is kept", async () => {
    const r = await request({ safeReturnEnabled: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.safeReturnStored, true);
    assert.deepEqual(choices(r.body.booking.id), [{ user_id: traveler, safe_return_enabled: true }]);
  });

  it("off, and an older app that says nothing: no row", async () => {
    const off = await request({ safeReturnEnabled: false }), old = await request();
    assert.deepEqual([off.status, old.status], [201, 201]);
    assert.deepEqual([choices(off.body.booking.id), choices(old.body.booking.id)], [[], []]);
    assert.equal("safeReturnStored" in old.body, false);
  });

  it("a choice that the database refuses is told, and the booking is there all the same", async () => {
    bridge.faults.push(({ method, target }) => (method === "POST" && target === "rent_buddy_emergency_contacts_snapshot" ? { status: 500, body: { message: "no" } } : null));
    const r = await request({ safeReturnEnabled: true });
    assert.deepEqual([r.status, r.body.safeReturnStored], [201, false]);
    assert.deepEqual([bookings().map((b) => b.id), choices(r.body.booking.id)], [[r.body.booking.id], []]);
    assert.equal(logged.filter((t) => /NOT stored/.test(t)).length, 1);
  });

  it("a write that failed once is done the second time", async () => {
    let refused = 0;
    bridge.faults.push(({ method, target }) => (method === "POST" && target === "rent_buddy_emergency_contacts_snapshot" && refused++ === 0 ? { status: 500, body: { message: "no" } } : null));
    const id = await booked();
    assert.deepEqual([refused, choices(id)], [2, [{ user_id: traveler, safe_return_enabled: true }]]);
  });
});

describe("the question at the end of the session", { skip }, () => {
  it("comes once, to the traveller alone, when the booked length is over", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(2 * HOUR - 5 * MINUTE)}`);
    await remindOfEndedSessions(bridge.client);
    assert.deepEqual(notices(), [], "five minutes are left");
    set(id, `started_at=${ago(2 * HOUR + MINUTE)}`);
    assert.deepEqual(await remindOfEndedSessions(bridge.client), { sent: 1, failed: 0 });
    await remindOfEndedSessions(bridge.client);
    assert.deepEqual(notices(), [{
      user_id: traveler, event_type: "safe_return.reminder", category: "safe_return", priority: "urgent", source_id: id,
      body: "Your time with your Buddy is over. Are you all right? Tap to open your booking.", action_url: `/rent-a-buddy/bookings/${id}`,
    }]);
  });

  it("does not come to somebody who switched it off, nor for a choice of the Buddy", async () => {
    const off = await request({ safeReturnEnabled: false }), id = off.body.booking.id as string;
    exec(`INSERT INTO public.rent_buddy_emergency_contacts_snapshot(booking_id,user_id,safe_return_enabled) VALUES('${id}','${buddy}',true),('${id}','${traveler}',false);`);
    set(id, `status='in_progress', started_at=${ago(3 * HOUR)}`);
    assert.deepEqual([await remindOfEndedSessions(bridge.client), notices()], [{ sent: 0, failed: 0 }, []]);
  });

  it("waits for time that was added, and asks about time that is added later once more", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(2 * HOUR + MINUTE)}, duration_h=3`);
    await remindOfEndedSessions(bridge.client);
    assert.equal(notices().length, 0);
    set(id, "duration_h=2"); await remindOfEndedSessions(bridge.client);
    set(id, `duration_h=3, started_at=${ago(3 * HOUR + MINUTE)}`); await remindOfEndedSessions(bridge.client);
    assert.equal(notices().length, 2);
  });

  it("a session ended early is asked about 15 minutes later, whoever ended it", async () => {
    for (const status of ["completed", "completed_pending_traveler_confirmation"]) {
      const id = await booked();
      set(id, `status='${status}', started_at=${ago(HOUR)}, completed_at=${ago(14 * MINUTE)}`);
      await remindOfEndedSessions(bridge.client);
      assert.equal(notices().filter((n) => n.source_id === id).length, 0, "the two can still be together");
      set(id, `completed_at=${ago(16 * MINUTE)}`);
      await remindOfEndedSessions(bridge.client);
      assert.equal(notices().filter((n) => n.source_id === id).length, 1);
    }
  });

  it("nobody pressed Start: the booked time counts, where the start is known", async () => {
    const id = await booked(), [day, time] = justOver();
    set(id, `status='scheduled', booking_date='${day}', start_time=NULL`);
    await remindOfEndedSessions(bridge.client);
    assert.equal(notices().length, 0, "without a start time nothing says when it is over");
    set(id, `start_time='${time}'`);
    await remindOfEndedSessions(bridge.client);
    assert.equal(notices().length, 1);
  });

  it("comes on a database without 4202 as well, where a booking has no instant and no zone of its own", async () => {
    let refused = 0;
    bridge.faults.push(({ method, target, params }) => (method === "GET" && target === "rent_buddy_bookings" && /rab_/.test(params.get("select") ?? "")
      ? (refused++, { status: 400, body: { code: "42703", message: "column rent_buddy_bookings.rab_starts_at does not exist" } }) : null));
    const started = await booked(), waiting = await booked(), [day, time] = justOver();
    set(started, `status='in_progress', started_at=${ago(2 * HOUR + MINUTE)}`);
    set(waiting, `status='confirmed', booking_date='${day}', start_time='${time}'`);
    assert.deepEqual(await remindOfEndedSessions(bridge.client), { sent: 2, failed: 0 });
    assert.ok(refused > 0, "the columns were asked for");
    assert.deepEqual(notices().map((n) => n.source_id).sort(), [started, waiting].sort());
  });

  it("does not come for a booking that never took place, nor hours too late", async () => {
    for (const status of ["requested", "declined", "expired", "cancelled_by_traveler", "cancelled_by_buddy"]) {
      const [day, time] = justOver();
      set(await booked(), `status='${status}', booking_date='${day}', start_time='${time}'`);
    }
    set(await booked(), `status='in_progress', started_at=${ago(7 * HOUR)}`);
    assert.deepEqual([await remindOfEndedSessions(bridge.client), notices()], [{ sent: 0, failed: 0 }, []]);
  });

  it("the minute loop that the server starts sends it", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(2 * HOUR + MINUTE)}`);
    // Only the Buddy part of the loop is of interest here; Safe Return timers of other suites are not touched.
    bridge.faults.push(({ target }) => (/safe_return/.test(target) ? { status: 200, body: [] } : null));
    startSafeReturnScheduler();
    try {
      for (let waited = 0; notices().length === 0 && waited < 15_000; waited += 250) await new Promise((ok) => setTimeout(ok, 250));
    } finally { stopSafeReturnScheduler(); }
    assert.deepEqual(notices().map((n) => [n.user_id, n.source_id]), [[traveler, id]]);
  });

  it("a notice that could not be stored is counted, and comes a minute later", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(2 * HOUR + MINUTE)}`);
    // Only the read with this booking: a suite before this one can have left ended bookings of its own.
    bridge.faults.push(({ method, target, params }) => (method === "GET" && target === "rent_buddy_emergency_contacts_snapshot" && params.get("booking_id")?.includes(id) ? { status: 500, body: { message: "no" } } : null));
    assert.deepEqual(await remindOfEndedSessions(bridge.client), { sent: 0, failed: 1 });
    bridge.faults.length = 1;
    assert.deepEqual([await remindOfEndedSessions(bridge.client), notices().length], [{ sent: 1, failed: 0 }, 1]);
  });
});

describe("the switch on the session screen", { skip }, () => {
  const change = (who: string, id: string, on: unknown) => call(who, "PUT", `/rent-a-buddy/bookings/${id}/safety/safe-return`, { on });
  const page = (who: string, id: string) => call(who, "GET", `/rent-a-buddy/bookings/${id}`);

  it("shows what is stored, and what it changes decides whether the question comes", async () => {
    const id = await booked({ safeReturnEnabled: false });
    set(id, `status='in_progress', started_at=${ago(2 * HOUR - 5 * MINUTE)}`);
    assert.equal((await page(traveler, id)).body.booking.safeReturnCheckIn, false);
    for (const on of [true, false, true]) {
      const r = await change(traveler, id, on);
      assert.deepEqual([r.status, r.body], [200, { ok: true, safeReturnCheckIn: on }]);
      assert.deepEqual(choices(id), [{ user_id: traveler, safe_return_enabled: on }]);
      assert.equal((await page(traveler, id)).body.booking.safeReturnCheckIn, on);
    }
    set(id, `started_at=${ago(2 * HOUR + MINUTE)}`);
    assert.deepEqual(await remindOfEndedSessions(bridge.client), { sent: 1, failed: 0 });
  });

  it("switched off during the session, the question that was asked for does not come", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(HOUR)}`);
    assert.equal((await change(traveler, id, false)).status, 200);
    set(id, `started_at=${ago(2 * HOUR + MINUTE)}`);
    assert.deepEqual([await remindOfEndedSessions(bridge.client), notices()], [{ sent: 0, failed: 0 }, []]);
  });

  it("is the traveller's alone: the Buddy cannot change it, and learns nothing of it", async () => {
    const id = await booked();
    set(id, "status='in_progress', started_at=now()");
    for (const who of [buddy, stranger]) {
      const r = await change(who, id, false);
      assert.deepEqual([r.status, r.body], [404, { error: "not_found" }]);
    }
    assert.deepEqual(choices(id), [{ user_id: traveler, safe_return_enabled: true }]);
    const read = await page(buddy, id);
    assert.equal(read.status, 200);
    for (const path of [`/rent-a-buddy/bookings/${id}`, "/rent-a-buddy/me/requests", "/rent-a-buddy/dashboard/requests", `/rent-a-buddy/bookings/${id}/events`]) {
      assert.doesNotMatch(JSON.stringify((await call(buddy, "GET", path)).body), /safe.?return/i, path);
    }
  });

  // Until 2026-12-25 a change was refused from the moment the session was ended, and the question came all the same 15 minutes later.
  it("after an early end the question can still be switched off, and on, until it comes", async () => {
    for (const status of ["completed", "completed_pending_traveler_confirmation"]) for (const on of [false, true]) {
      const id = await booked({ safeReturnEnabled: !on });
      set(id, `status='${status}', started_at=${ago(HOUR)}, completed_at=${ago(10 * MINUTE)}`);
      assert.equal((await page(traveler, id)).body.booking.safeReturnToCome, true);
      assert.equal((await change(traveler, id, on)).status, 200);
      assert.deepEqual(choices(id), [{ user_id: traveler, safe_return_enabled: on }]);
      set(id, `completed_at=${ago(16 * MINUTE)}`);
      await remindOfEndedSessions(bridge.client);
      assert.equal(notices().filter((n) => n.source_id === id).length, on ? 1 : 0, `${status}, switched ${on ? "on" : "off"}`);
      clear(); // a Buddy has one session at a time
    }
  });

  it("is not switched on when no question follows any more, and nothing else than on and off is a choice", async () => {
    const id = await booked({ safeReturnEnabled: false });
    assert.equal((await change(traveler, id, "yes")).status, 400);
    for (const over of [`status='in_progress', started_at=${ago(7 * HOUR)}`, `status='completed', started_at=${ago(8 * HOUR)}, completed_at=${ago(6 * HOUR)}`, ...["cancelled_by_buddy", "declined", "expired"].map((status) => `status='${status}', started_at=NULL, completed_at=NULL`)]) {
      set(id, over);
      const late = await change(traveler, id, true);
      assert.deepEqual([late.status, late.body.error, choices(id)], [409, "invalid_transition", []], over);
      assert.equal((await page(traveler, id)).body.booking.safeReturnToCome, false, over);
      assert.deepEqual([await remindOfEndedSessions(bridge.client), notices()], [{ sent: 0, failed: 0 }, []], over);
    }
  });

  it("a session that nobody ended can be switched off however late it is, because time can still be added", async () => {
    const id = await booked();
    set(id, `status='in_progress', started_at=${ago(7 * HOUR)}`);
    assert.equal((await change(traveler, id, false)).status, 200);
    set(id, `duration_h=6.9`);
    assert.deepEqual([choices(id), await remindOfEndedSessions(bridge.client)], [[{ user_id: traveler, safe_return_enabled: false }], { sent: 0, failed: 0 }]);
  });

  it("a session that is over for long keeps its choice", async () => {
    const id = await booked();
    set(id, `status='completed', started_at=${ago(8 * HOUR)}, completed_at=${ago(6 * HOUR)}`);
    assert.equal((await change(traveler, id, false)).status, 409);
    assert.deepEqual(choices(id), [{ user_id: traveler, safe_return_enabled: true }]);
  });

  it("a choice that cannot be read is not called off, and one that cannot be stored is not called saved", async () => {
    const id = await booked();
    bridge.faults.push(({ target }) => (target === "rent_buddy_emergency_contacts_snapshot" ? { status: 500, body: { message: "no" } } : null));
    const read = await page(traveler, id);
    assert.deepEqual([read.status, "safeReturnCheckIn" in read.body.booking], [200, false]);
    assert.equal((await change(traveler, id, false)).status, 500);
    bridge.faults.length = 1;
    assert.deepEqual(choices(id), [{ user_id: traveler, safe_return_enabled: true }]);
  });
});

describe("the meeting place", { skip }, () => {
  const PLACE = "Rossio, by the fountain";
  const stored = (id: string) => rows<Row>(`SELECT rab_meeting_label AS place, rab_quote_version AS quote, notes FROM public.rent_buddy_bookings WHERE id='${id}'`)[0]!;
  /** Where the app shows it to each of them. */
  async function shown(id: string): Promise<Row> {
    const [mine, theirs, asked, now] = await Promise.all([
      call(traveler, "GET", `/rent-a-buddy/bookings/${id}`), call(buddy, "GET", `/rent-a-buddy/bookings/${id}`),
      call(buddy, "GET", "/rent-a-buddy/dashboard/requests"), call(buddy, "GET", "/rent-a-buddy/me/requests"),
    ]);
    const of = (list: Row) => list.body.requests.find((b: Row) => b.id === id)?.meetingPlace;
    return { traveller: mine.body.booking.meetingPlace, buddy: theirs.body.booking.meetingPlace, requests: of(asked), safety: of(now) };
  }

  it("of a request without a start time is stored, and both people read it", async () => {
    const r = await request({ meetupLocation: `  ${PLACE} `, notes: "I like tiles." });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.booking.id;
    assert.equal(r.body.booking.meetingPlace, PLACE);
    assert.deepEqual(stored(id), { place: PLACE, quote: null, notes: "I like tiles." });
    assert.deepEqual(await shown(id), { traveller: PLACE, buddy: PLACE, requests: PLACE, safety: PLACE });
  });

  it("stays with the booking through the accepted, running and ended session", async () => {
    const id = (await request({ meetupLocation: PLACE })).body.booking.id;
    for (const status of ["confirmed", "in_progress", "completed"]) {
      set(id, `status='${status}', started_at=${status === "confirmed" ? "NULL" : "now()"}`);
      assert.deepEqual([stored(id).place, (await shown(id)).buddy], [PLACE, PLACE], status);
      const list = await call(buddy, "GET", `/me/buddy-requests?status=${status}&limit=50`); // the Buddy's own list of sessions
      assert.deepEqual(list.body.requests.map((b: Row) => [b.id, b.meeting_place]), [[id, PLACE]], status);
    }
  });

  it("goes with a booking that is booked again", async () => {
    const id = (await request({ meetupLocation: PLACE })).body.booking.id;
    set(id, "status='completed', started_at=now()-interval '3 hours', completed_at=now()-interval '1 hour'");
    const again = await call(traveler, "POST", `/rent-a-buddy/bookings/${id}/rebook`, { bookingDate: tomorrow() });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.notEqual(again.body.bookingId, id);
    assert.equal(stored(again.body.bookingId).place, PLACE);
  });

  it("of the short request route is stored too, and a private one refused there as well", async () => {
    const short = (meetupLocation: string) => call(traveler, "POST", `/rent-a-buddy/buddies/${profile}/request`, { bookingDate: tomorrow(), durationH: 2, city: "Lisbon", category: "city", meetupLocation });
    const r = await short(PLACE);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([stored(r.body.booking.id).place, (await shown(r.body.booking.id)).requests], [PLACE, PLACE]);
    const refused = await short("my apartment");
    assert.deepEqual([refused.status, refused.body.error, bookings().length], [400, "invalid_location", 1]);
  });

  for (const [what, body] of [
    ["the database says so", { code: "PGRST204", message: "Could not find the 'rab_meeting_label' column of 'rent_buddy_bookings' in the schema cache" }],
    ["our own client says so", { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." }],
  ] as const) {
    it(`a database without the column takes the booking once, and the answer names no place (${what})`, async () => {
      let refused = 0;
      bridge.faults.push(({ method, target, body: sent }) => (method === "POST" && target === "rent_buddy_bookings" && "rab_meeting_label" in (sent as Row) ? (refused++, { status: 400, body }) : null));
      const r = await request({ meetupLocation: PLACE });
      assert.deepEqual([r.status, refused, bookings().length], [201, 1, 1], JSON.stringify(r.body));
      assert.equal("meetingPlace" in r.body.booking, false);
    });
  }

  it("another refusal of the database is not answered by leaving the place out", async () => {
    bridge.faults.push(({ method, target, body: sent }) => (method === "POST" && target === "rent_buddy_bookings" && "rab_meeting_label" in (sent as Row) ? { status: 400, body: { code: "23514", message: "no" } } : null));
    assert.deepEqual([(await request({ meetupLocation: PLACE })).status, bookings()], [500, []]);
  });

  it("longer than an exact appointment allows is refused, and nothing is stored", async () => {
    const r = await request({ meetupLocation: "x".repeat(401) });
    assert.deepEqual([r.status, r.body.error, bookings()], [400, "invalid_appointment", []]);
  });

  it("that is private is refused for every Buddy, and nothing is stored", async () => {
    for (const meetupLocation of ["My apartment, 3rd floor", "Hotel room 12", "my Airbnb near the station"]) {
      const r = await request({ meetupLocation });
      assert.deepEqual([r.status, r.body.error], [400, "invalid_location"], meetupLocation);
    }
    assert.deepEqual(bookings(), []);
  });
});

describe("another meeting place that the Buddy suggests", { skip }, () => {
  const PLACE = "Rossio, by the fountain", OTHER = "Café A Brasileira, Lisbon";
  const suggest = (id: string, body: Row, who = buddy) => call(who, "POST", `/rent-a-buddy/bookings/${id}/suggest`, body);
  const answer = (id: string, changeRequestId: string, decision: "accept" | "decline", who = traveler) => call(who, "POST", `/rent-a-buddy/bookings/${id}/respond-change-request`, { changeRequestId, decision });
  const filed = (id: string) => rows<Row>(`SELECT id, change_field, current_value, proposed_value, reason, status FROM public.buddy_booking_change_requests WHERE booking_id='${id}' ORDER BY created_at, change_field`);
  const read = async (id: string, who = traveler) => ((await call(who, "GET", `/rent-a-buddy/bookings/${id}/change-requests`)).body.changeRequests as Row[]);
  const place = (id: string) => rows<Row>(`SELECT rab_meeting_label AS place FROM public.rent_buddy_bookings WHERE id='${id}'`)[0]!.place;
  const asked = async (over: Row = {}) => (await request({ meetupLocation: PLACE, ...over })).body.booking.id as string;

  it("reaches the traveller as a change of its own, and the booking has it once they accept", async () => {
    const id = await asked();
    const sent = await suggest(id, { proposedDate: tomorrow(), proposedLocation: ` ${OTHER} `, message: "There is shade." });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const seen = (await read(id)).find((c) => c.changeField === "meeting_place");
    assert.ok(seen, "the traveller reads of another place");
    assert.deepEqual([seen.currentValue, seen.proposedValue, seen.reason, seen.status, seen.requestedByMe], [{ meeting_place: PLACE }, { meeting_place: OTHER }, "There is shade.", "pending", false]);
    assert.equal(place(id), PLACE, "nothing changes before the answer");
    assert.equal((await answer(id, seen.id, "accept", buddy)).status, 403);
    assert.equal((await answer(id, seen.id, "accept")).status, 200);
    assert.deepEqual([place(id), filed(id).find((c) => c.id === seen.id)!.status], [OTHER, "approved"]);
    for (const who of [traveler, buddy]) assert.equal((await call(who, "GET", `/rent-a-buddy/bookings/${id}`)).body.booking.meetingPlace, OTHER);
  });

  it("declined, the place stays", async () => {
    const id = await asked();
    await suggest(id, { proposedLocation: OTHER });
    const [only] = filed(id);
    assert.equal((await answer(id, only!.id, "decline")).status, 200);
    assert.deepEqual([place(id), filed(id).map((c) => c.status)], [PLACE, ["declined"]]);
  });

  it("also for a booking that has no place yet", async () => {
    const id = await asked({ meetupLocation: undefined });
    await suggest(id, { proposedLocation: OTHER });
    const [seen] = await read(id);
    assert.deepEqual([seen!.currentValue, seen!.proposedValue], [{ meeting_place: null }, { meeting_place: OTHER }]);
    await answer(id, seen!.id, "accept");
    assert.equal(place(id), OTHER);
  });

  it("does not leave a copy of the traveller's place in the request, where no account deletion would find it", async () => {
    const id = await asked();
    await suggest(id, { proposedLocation: OTHER });
    assert.deepEqual(filed(id).map((c) => [c.change_field, c.current_value]), [["meeting_place", {}]]);
  });

  it("is no suggestion when it is the same place, or the city that an older app sends by itself", async () => {
    const id = await asked();
    for (const same of [PLACE, PLACE.toUpperCase(), "Lisbon", " lisbon "]) {
      const r = await suggest(id, { proposedDate: tomorrow(), proposedLocation: same });
      assert.equal(r.status, 201, same);
    }
    assert.deepEqual([...new Set(filed(id).map((c) => c.change_field))], ["date"]);
    const nothing = await suggest(id, { proposedLocation: "Lisbon" });
    assert.deepEqual([nothing.status, nothing.body.error, filed(id).length], [400, "invalid_payload", 4]);
  });

  it("must be public, and nothing of a refused suggestion is stored", async () => {
    const id = await asked();
    for (const [proposedLocation, error] of [["my apartment", "invalid_location"], ["Hotel room 12", "invalid_location"], ["x".repeat(401), "invalid_appointment"]]) {
      const r = await suggest(id, { proposedDate: tomorrow(), proposedLocation });
      assert.deepEqual([r.status, r.body.error], [400, error]);
    }
    assert.deepEqual(filed(id), []);
  });

  it("is scanned: the staff see whose words it were, the account stays as it was, and the history does not repeat it", async () => {
    const id = await asked(), flags = () => rows<Row>(`SELECT flagged_user_id, booking_id, source_type, category FROM public.rent_buddy_policy_flags WHERE flagged_user_id IN ('${traveler}','${buddy}')`);
    const refused = await suggest(id, { proposedLocation: "Rossio, and pay outside" });
    assert.deepEqual([refused.status, refused.body.error, filed(id)], [400, "policy_violation", []]);
    assert.deepEqual(flags(), [{ flagged_user_id: buddy, booking_id: id, source_type: "booking_note", category: "off_app_payment" }]);
    // The name of a real place can hold such a word: it is refused and shown to the staff, and does nothing to anybody.
    assert.deepEqual(await suggest(id, { proposedLocation: "Escort Coffee" }).then((r) => [r.status, r.body.error]), [400, "policy_violation"]);
    assert.deepEqual(rows<Row>(`SELECT (SELECT count(*)::int FROM public.rent_buddy_user_limits WHERE user_id IN ('${traveler}','${buddy}')) AS limits, admin_status, risk_hold FROM public.rent_buddy_profiles WHERE user_id='${buddy}'`), [{ limits: 0, admin_status: "active", risk_hold: false }]);
    assert.equal((await suggest(id, { proposedLocation: OTHER })).status, 201);
    for (let i = 0; i < 40 && rows<Row>(`SELECT id FROM public.buddy_booking_events WHERE booking_id='${id}' AND event='changes_suggested'`).length === 0; i += 1) await new Promise((ok) => setTimeout(ok, 50));
    const [event] = rows<Row>(`SELECT metadata FROM public.buddy_booking_events WHERE booking_id='${id}' AND event='changes_suggested'`);
    assert.ok(event, "the history says that something was suggested"); assert.equal(JSON.stringify(event).includes("Brasileira"), false);
  });

  it("a present place that cannot be read is left out, not called missing; and an accept that the database refuses changes nothing", async () => {
    const id = await asked();
    await suggest(id, { proposedLocation: OTHER });
    const gone = { status: 400, body: { code: "PGRST204", message: "Could not find the 'rab_meeting_label' column of 'rent_buddy_bookings' in the schema cache" } };
    let refused = 0;
    bridge.faults.push(({ method, target, params }) => (target === "rpc/rab_decide_booking_change" // the acceptance writes the place there (4467)
      || target === "rent_buddy_bookings" && (method === "PATCH" || /rab_meeting_label/.test(params.get("select") ?? "")) ? (refused++, gone) : null));
    const [seen] = await read(id);
    assert.deepEqual([refused, seen!.currentValue, seen!.proposedValue], [1, {}, { meeting_place: OTHER }]);
    const accepted = await answer(id, seen!.id, "accept");
    assert.ok(accepted.status >= 500, String(accepted.status));
    assert.deepEqual([refused, place(id), filed(id)[0]!.status], [2, PLACE, "pending"]);
  });

  it("does not change an exact appointment: the answer says that it needs a new offer", async () => {
    const id = await asked();
    set(id, `rab_quote_version=1, start_time='10:00', rab_zone='UTC', rab_starts_at='${tomorrow()}T10:00:00Z', status='scheduled'`);
    assert.equal((await suggest(id, { proposedLocation: OTHER })).status, 201);
    const refused = await answer(id, filed(id)[0]!.id, "accept");
    assert.deepEqual([refused.status, refused.body.error], [409, "appointment_review_required"]);
    assert.deepEqual([place(id), filed(id)[0]!.status], [PLACE, "pending"]);
  });
});

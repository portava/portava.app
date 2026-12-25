/**
 * Another meeting place for a Buddy booking, from the form to both people.
 *
 * The form "Suggest changes" had a field for the place, and the server put what
 * was typed there into the history of the booking and nowhere else: the
 * traveller had nothing to accept, and with only a place the answer was "sent"
 * although nothing was.
 *
 * Every case suggests and answers through the real routes, reads the rows from
 * another connection, and reads the booking back through every route the app
 * shows a booking from, as each of the two people. The schema is the migrated
 * one: rab_suggest_booking_changes (4372) and the guard of exact appointments
 * (4202, 4259) are the real ones. PostgREST is postgrestSqlBridge. All people
 * are synthetic.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { specAliasRewrite } from "../../lib/specAliasRewrite.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.js";
import { buddyWorld } from "./bookingOwnerBuddyWorld.js";
import { HAVE_DB } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

type Row = Record<string, any>;
const PLACE = "Café Rossio, by the fountain";
const NOTES = "Architecture and public squares";

describe("a suggested meeting place", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
  let w: World, pool: pg.Pool, bridge: Bridge, server: Server, origin: string;
  let traveler: string, buddy: string, stranger: string, profile: string;
  const people: Record<string, string> = {};

  async function person(label: string): Promise<string> {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,'Synthetic') ON CONFLICT(id) DO NOTHING", [id, `${label}_${id.slice(0, 8)}`]);
    people[id] = id;
    return id;
  }
  async function buddyPage(user: string): Promise<string> {
    const id = randomUUID();
    await w.root.all(`INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,country,status,admin_status,verified,hourly_rate_usd)
      VALUES ($1,$2,'Synthetic Buddy','Testville','PT','active','active',true,20)`, [id, user]);
    return id;
  }

  before(async () => {
    w = await bookingOwnerWorld("suggestedplace");
    pool = new pg.Pool({ connectionString: w.url, max: 6 });
    const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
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
    // Only this copy of the database is open for bookings; it is dropped at the end.
    await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('rent_buddy_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    traveler = await person("sptraveler"); buddy = await person("spbuddy"); stranger = await person("spstranger");
    profile = await buddyPage(buddy);

    bridge = makeBridge(engine, { url: "https://suggested-place.invalid", tokens: () => people });
    _setTestServiceClient(bridge.client);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
    app.use(specAliasRewrite);
    for (const route of ["rentABuddy", "rentABuddySpec"]) app.use("/api", (await import(`../../routes/${route}.js`)).default);
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); }
    _setTestServiceClient(null as never);
    await new Promise((ok) => setTimeout(ok, 200)); // what the last request left behind
    await pool?.end();
    await w?.close();
  });

  async function call(who: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Row }> {
    const res = await fetch(`${origin}/api${path}`, {
      method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Row };
  }

  let day = 10;
  /** An ordinary waiting request, as POST /rent-a-buddy/bookings stores one. */
  async function booking(over: Row = {}): Promise<string> {
    const id = randomUUID(), date = new Date(Date.now() + day++ * 86_400_000).toISOString().slice(0, 10);
    const row: Row = { id, traveler_id: traveler, buddy_id: profile, status: "requested", booking_date: date, start_time: "10:00", duration_h: 2, group_size: 1,
      city: "Testville", category: "city", notes: NOTES, total_usd: 40, payment_mode: "full_in_app", expires_at: new Date(Date.now() + 48 * 3_600_000).toISOString(), ...over };
    const keys = Object.keys(row);
    await w.root.all(`INSERT INTO public.rent_buddy_bookings(${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
    return id;
  }
  const stored = async (id: string) => (await w.root.all<Row>("SELECT * FROM public.rent_buddy_bookings WHERE id=$1", [id]))[0]!;
  const rows = (id: string) => w.root.all<Row>("SELECT id, requested_by, change_field, current_value, proposed_value, reason, status FROM public.buddy_booking_change_requests WHERE booking_id=$1 ORDER BY change_field, created_at", [id]);
  const suggest = (who: string, id: string, body: Row) => call(who, "POST", `/rent-a-buddy/bookings/${id}/suggest`, body);
  const answer = (who: string, id: string, changeRequestId: string, decision: string) => call(who, "POST", `/rent-a-buddy/bookings/${id}/respond-change-request`, { changeRequestId, decision });
  async function suggestions(who: string, id: string): Promise<Row[]> {
    const r = await call(who, "GET", `/rent-a-buddy/bookings/${id}/change-requests`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.changeRequests;
  }
  /** The kinds of the booking's history, once a suggestion is in it. It is written after the answer. No line may name a place. */
  async function history(id: string): Promise<string[]> {
    const lines = () => w.root.all<{ event: string; metadata: Row }>("SELECT event, metadata FROM public.buddy_booking_events WHERE booking_id=$1 ORDER BY created_at", [id]);
    for (let n = 0; n < 40 && !(await lines()).length; n++) await new Promise((ok) => setTimeout(ok, 25));
    const all = await lines(); assert.doesNotMatch(JSON.stringify(all), /Rossio|Museum entrance|Testville/i);
    return all.map(({ event }) => event);
  }
  /** Suggests `place` as the Buddy, and gives the number of the suggestion as the traveller reads it. */
  async function placeSuggested(id: string, place = PLACE): Promise<string> {
    const sent = await suggest(buddy, id, { proposedLocation: place });
    assert.equal(sent.status, 201, JSON.stringify([sent.body, bridge.failed.slice(-3), bridge.unmodelled]));
    const waiting = (await suggestions(traveler, id)).filter((c) => c.status === "pending" && c.changeField === "meeting_place");
    assert.equal(waiting.length, 1);
    return waiting[0]!.id;
  }

  /** Every place where the app shows this booking in `status`: the meeting place and the notes, to each of the two people. */
  async function assertShown(id: string, status: string, place: string | null, notes: string | null): Promise<void> {
    const from: Array<[string, string, string, string]> = [
      ["traveller: the booking page and the session screen", traveler, `/rent-a-buddy/bookings/${id}`, "booking"],
      ["traveller: my bookings", traveler, "/rent-a-buddy/bookings", "bookings"],
      ["traveller: the other list of my bookings", traveler, "/me/buddy-bookings", "bookings"],
      ["Buddy: the booking page and the session screen", buddy, `/rent-a-buddy/bookings/${id}`, "booking"],
      ["Buddy: sessions", buddy, `/me/buddy-requests?status=${status}&limit=50`, "requests"],
      ...(status === "requested" ? [["Buddy: requests", buddy, "/rent-a-buddy/dashboard/requests", "requests"]] as Array<[string, string, string, string]> : []),
    ];
    const seen: Record<string, unknown> = {};
    for (const [where, who, path, key] of from) {
      const r = await call(who, "GET", path);
      assert.equal(r.status, 200, `${where}: ${JSON.stringify(r.body)}`);
      const row = [r.body[key]].flat().find((b: Row) => b.id === id);
      assert.ok(row, `${where}: the booking is not in the answer`);
      seen[where] = [row.meetingPlace ?? row.meeting_place ?? null, row.notes];
    }
    assert.deepEqual(seen, Object.fromEntries(from.map(([where]) => [where, [place, notes]])));
  }

  it("reaches the traveller, and once accepted it is stored and shown to both people until the session runs", async () => {
    const id = await booking(), before = await stored(id);
    const sent = await suggest(buddy, id, { proposedLocation: `  ${PLACE.replace(" by", "\n by")} `, message: "The museum is closed that day" });
    assert.equal(sent.status, 201, JSON.stringify([sent.body, bridge.failed.slice(-3), bridge.unmodelled]));
    const [row, ...more] = await rows(id);
    assert.deepEqual([row, more], [{ id: row!.id, requested_by: buddy, change_field: "meeting_place", current_value: {}, proposed_value: { meeting_place: PLACE }, reason: "The museum is closed that day", status: "pending" }, []]);

    assert.deepEqual(await history(id), ["changes_suggested"]); // the row goes with an account, and a copy in the history would stay

    // Nothing changes before the answer.
    assert.deepEqual(await stored(id), before);
    await assertShown(id, "requested", null, NOTES);
    for (const [who, requestedByMe] of [[traveler, false], [buddy, true]] as const) {
      const [shown] = await suggestions(who, id);
      assert.deepEqual([shown!.id, shown!.changeField, shown!.currentValue, shown!.proposedValue, shown!.status, shown!.requestedByMe],
        [row!.id, "meeting_place", { meeting_place: null }, { meeting_place: PLACE }, "pending", requestedByMe]);
    }

    const accepted = await answer(traveler, id, row!.id, "accept");
    assert.equal(accepted.status, 200, JSON.stringify([accepted.body, bridge.failed.slice(-3)]));
    const now = await stored(id);
    assert.deepEqual({ ...now, updated_at: null }, { ...before, updated_at: null, rab_meeting_label: PLACE }); // the place, and nothing else
    assert.equal((await rows(id))[0]!.status, "approved");
    await assertShown(id, "requested", PLACE, NOTES);

    // It is still an ordinary request: the ordinary buttons work, and they refuse an exact appointment.
    const taken = await call(buddy, "POST", `/rent-a-buddy/bookings/${id}/start`);
    assert.equal(taken.status, 409);
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='scheduled', confirmed_at=now() WHERE id=$1", [id]);
    await assertShown(id, "scheduled", PLACE, NOTES);
    await w.root.all("UPDATE public.rent_buddy_bookings SET status='in_progress', started_at=now() WHERE id=$1", [id]);
    await assertShown(id, "in_progress", PLACE, NOTES);
  });

  it("is one suggestion of several: each is answered by itself, and a declined place changes nothing", async () => {
    const id = await booking({ rab_meeting_label: "Museum entrance" }), before = await stored(id);
    const sent = await suggest(buddy, id, { proposedTime: "15:00", proposedDurationH: 3, proposedLocation: PLACE });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const all = await rows(id), of = (field: string) => all.find((r) => r.change_field === field)!.id;
    assert.deepEqual(all.map((r) => r.change_field), ["duration_h", "meeting_place", "start_time"]);
    assert.equal((await answer(traveler, id, of("start_time"), "accept")).status, 200);
    assert.deepEqual([(await stored(id)).start_time, (await stored(id)).rab_meeting_label], ["15:00:00", "Museum entrance"]);

    const place = async () => (await suggestions(traveler, id)).find((c) => c.changeField === "meeting_place")!;
    assert.deepEqual((await place()).currentValue, { meeting_place: "Museum entrance" }); // read from the booking
    assert.equal((await answer(traveler, id, of("meeting_place"), "decline")).status, 200);
    assert.deepEqual([(await place()).status, (await place()).currentValue], ["declined", {}]);
    assert.deepEqual({ ...(await stored(id)), updated_at: null }, { ...before, updated_at: null, start_time: "15:00:00" });
    assert.deepEqual((await rows(id)).map((r) => [r.change_field, r.status]), [["duration_h", "pending"], ["meeting_place", "declined"], ["start_time", "approved"]]);
    await assertShown(id, "requested", "Museum entrance", NOTES);
  });

  it("the traveller can suggest one too, and only the other person can accept it", async () => {
    const id = await booking({ status: "scheduled" });
    assert.equal((await suggest(traveler, id, { proposedLocation: PLACE })).status, 201);
    const [row] = await rows(id);
    assert.ok(row, "nothing was stored");
    for (const [who, status] of [[traveler, 403], [stranger, 403]] as const) assert.equal((await answer(who, id, row.id, "accept")).status, status);
    assert.equal((await stored(id)).rab_meeting_label, null);
    assert.equal((await answer(buddy, id, row.id, "accept")).status, 200);
    await assertShown(id, "scheduled", PLACE, NOTES);
  });

  it("what changes nothing is no suggestion: the city that older apps send, the place of now, and no words", async () => {
    const id = await booking({ rab_meeting_label: "Museum entrance" });
    const events = () => w.root.one<number>("SELECT count(*)::int FROM public.buddy_booking_events WHERE booking_id=$1", [id]);
    for (const proposedLocation of ["Testville", " testville ", "museum  entrance", " \n ", 7, { type: "public" }]) {
      const r = await suggest(buddy, id, { proposedLocation });
      assert.deepEqual([r.status, r.body.error], [400, "invalid_payload"], JSON.stringify(proposedLocation));
    }
    assert.deepEqual([await rows(id), await events()], [[], 0]);
    // Beside a real change it is left out, and the history does not name it either.
    assert.equal((await suggest(buddy, id, { proposedTime: "16:00", proposedLocation: "Testville" })).status, 201);
    assert.deepEqual((await rows(id)).map((r) => r.change_field), ["start_time"]);
    assert.deepEqual(await history(id), ["changes_suggested"]);
  });

  it("has to be a public place", async () => {
    const id = await booking();
    for (const place of ["My apartment, third floor", "Hotel room 12"]) {
      const r = await suggest(buddy, id, { proposedTime: "17:00", proposedLocation: place });
      assert.deepEqual([r.status, r.body.error], [400, "invalid_location"]);
    }
    const long = await suggest(buddy, id, { proposedLocation: "x".repeat(401) });
    assert.deepEqual([long.status, long.body.error], [400, "invalid_payload"]);
    assert.deepEqual(await rows(id), []); // not the time either: a suggestion is stored whole or not at all
    // And it is asked again at the answer, of a suggestion that is already there.
    const [{ id: private_ }] = await w.root.all<{ id: string }>("INSERT INTO public.buddy_booking_change_requests(booking_id,requested_by,change_field,proposed_value) VALUES ($1,$2,'meeting_place','{\"meeting_place\":\"My apartment\"}') RETURNING id", [id, buddy]) as [{ id: string }];
    const r = await answer(traveler, id, private_, "accept");
    assert.deepEqual([r.status, r.body.error], [400, "invalid_location"]);
    assert.deepEqual([(await stored(id)).rab_meeting_label, (await rows(id))[0]!.status], [null, "pending"]);
  });

  it("goes through the policy scan of a booking, against the person who wrote it", async () => {
    const other = await person("sppolicy"), page = await buddyPage(other), id = await booking({ buddy_id: page });
    const r = await suggest(other, id, { proposedLocation: "Rossio, and pay outside" });
    assert.deepEqual([r.status, r.body.error], [400, "policy_violation"]);
    assert.deepEqual(await rows(id), []);
    assert.deepEqual(await w.root.all("SELECT booking_id, source_type, category, severity FROM public.rent_buddy_policy_flags WHERE flagged_user_id=$1", [other]),
      [{ booking_id: id, source_type: "booking_note", category: "off_app_payment", severity: "high" }]);
    assert.equal(await w.root.one("SELECT full_in_app_payment_required FROM public.rent_buddy_user_limits WHERE user_id=$1", [other]), true);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.rent_buddy_policy_flags WHERE flagged_user_id=$1", [traveler]), 0);
  });

  it("replaces an earlier place that stands in front of the notes, so that both people read one place", async () => {
    // How a booking keeps its place on a database without the column (lib/rentBuddyMeetingPlace.ts).
    const id = await booking({ notes: `Public meeting place: Museum entrance\n${NOTES}` });
    await assertShown(id, "requested", "Museum entrance", NOTES);
    const request = await placeSuggested(id);
    assert.deepEqual((await suggestions(traveler, id))[0]!.currentValue, { meeting_place: "Museum entrance" });
    assert.equal((await answer(traveler, id, request, "accept")).status, 200);
    assert.deepEqual([(await stored(id)).rab_meeting_label, (await stored(id)).notes], [PLACE, NOTES]);
    await assertShown(id, "requested", PLACE, NOTES);
  });

  it("does not change an exact appointment, whose place is part of the offer", async () => {
    const r = await buddyWorld(w), a = await r.appointment();
    try {
      const guide = a.providers[0]!;
      people[a.traveler] = a.traveler; people[guide] = guide;
      const before = await stored(a.booking);
      assert.deepEqual([before.rab_quote_version, before.rab_meeting_label], [1, "Station"]);
      const sent = await suggest(guide, a.booking, { proposedLocation: PLACE });
      assert.deepEqual([sent.status, sent.body.error], [409, "appointment_review_required"]);
      assert.deepEqual(await rows(a.booking), []);
      // Nor when such a suggestion is there: not through the route, and not past the guard of the database.
      const [{ id: late }] = await w.root.all<{ id: string }>("INSERT INTO public.buddy_booking_change_requests(booking_id,requested_by,change_field,proposed_value) VALUES ($1,$2,'meeting_place',$3) RETURNING id", [a.booking, guide, { meeting_place: PLACE }]) as [{ id: string }];
      const taken = await answer(a.traveler, a.booking, late, "accept");
      assert.deepEqual([taken.status, taken.body.error], [409, "appointment_review_required"]);
      await assert.rejects(w.root.all("UPDATE public.rent_buddy_bookings SET rab_meeting_label=$2 WHERE id=$1", [a.booking, PLACE]), /immutable_appointment_terms/);
      assert.deepEqual([await stored(a.booking), (await rows(a.booking)).map((c) => c.status)], [before, ["pending"]]);
      const { body } = await call(a.traveler, "GET", `/rent-a-buddy/bookings/${a.booking}`);
      assert.deepEqual([body.booking.meetingPlace, body.booking.quoteVersion], ["Station", 1]);
    } finally { await r.stopApi(); }
  });
});

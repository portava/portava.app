/**
 * Today while people of one trip are in a layover (census-trips TR425), against the REAL MIGRATED SCHEMA, through the real
 * supabase-js client and the real routers: GET /trips/:id/today for two travellers on one connection and for a member
 * without a layover, before it, while it runs and after it ended. The rows behind every answer are read back, because an
 * answer without a layover proves nothing when there is none in the plan.
 *
 *   D1  the middle of the trip: each traveller is in their own layover, the third is not in any; one ends early, one by the clock
 *   D2  the day before the trip, its first day and its last day
 *   D3  a stay across all the days of the trip
 *   D4  a cancelled one, one that was taken out of the trip, one whose owner is gone, a row from before it said "solo"
 *   D5  a layover whose place its owner shared
 *   D6  what Compass is told about the day, on a trip whose whole crew has a layover
 *   D7  layovers switched off while one runs
 *
 * The clock of the process stands still at the moment a case is about, so it is noon in Tokyo on whatever day this runs.
 * Hong Kong, Singapore and Tokyo never change their clocks.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/layoverToday.db.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { executeTripCommand } from "../../domain/trips/commands/tripKernel.js";
import { buildTripCompassTodayProjection } from "../../domain/trips/projections/TripCompassTodayProjection.js";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";

const FLAGS_ON = {
  airport_mode_enabled: true, trip_flight_segments_enabled: true, layover_flight_connections_enabled: true,
  trip_kernel_enabled: true, trip_operational_projections_enabled: true, trip_private_anchor_sharing_enabled: true,
};
/** An instant in May 2031. The trip is in Tokyo from the 10th to the 14th; 03:00Z is noon there. */
const at = (day: string, hhmm: string) => Date.parse(`2031-05-${day}T${hhmm}:00Z`);
const iso = (ms: number) => new Date(ms).toISOString();
const shown = (day: string, hhmm: string) => `2031-05-${day}T${hhmm}`;

describe("Today and the layovers of a trip", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let app: PressedApp;

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([import("../../routes/layoverConnections.js"), import("../../server/trips/flightSegmentRoute.js"), import("../../server/trips/readRoutes/tripProjections.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
    mock.timers.enable({ apis: ["Date"], now: at("01", "03:00") });
  });
  after(async () => { mock.timers.reset(); await app?.close(); await db?.close(); });

  const clock = (day: string, hhmm: string) => mock.timers.setTime(at(day, hhmm));
  const one = async (sql: string) => (await db.query<any>(sql))[0];
  const planRow = (sessionId: string) => one(`SELECT * FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${sessionId}' ORDER BY created_at DESC LIMIT 1`);

  async function command(tripId: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
    const r = await executeTripCommand(db.client, { commandId: randomUUID(), tripId, actorUserId: actor.id, expectedTripVersion: null, idempotencyKey: randomUUID(), type, payload } as any);
    assert.ok(r.ok, `${type}: ${JSON.stringify(r)}`);
    return (r as any).result;
  }
  async function trip(owner: PressedUser, crew: PressedUser[]): Promise<string> {
    const id = randomUUID();
    await command(id, owner, "CREATE_TRIP", { title: "Tokyo", destination_city: "Tokyo", destination_country: "JP", start_date: "2031-05-10", end_date: "2031-05-14" });
    await command(id, owner, "UPDATE_TRIP", { patch: { timezone: "Asia/Tokyo" } });
    for (const p of crew) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${p.id}', 'member', 'accepted')`);
    return id;
  }
  /** Hong Kong to Singapore, there from 01:00Z, and on to Tokyo at 07:00Z: 09:00 to 15:00 in Singapore. */
  async function flights(user: PressedUser, tripId: string, day: string): Promise<{ arrivalSegmentId: string; departureSegmentId: string }> {
    const enter = async (body: Record<string, unknown>): Promise<string> => {
      const r = await app.call("POST", `/api/trips/${tripId}/flight-segments`, user, body);
      assert.equal(r.status, 201, r.raw);
      return r.body.segment.id;
    };
    return {
      arrivalSegmentId: await enter({ flight: "SQ 893", departureAirport: "HKG", arrivalAirport: "SIN", departureLocal: shown(day, "05:00"), arrivalLocal: shown(day, "09:00") }),
      departureSegmentId: await enter({ flight: "SQ 638", departureAirport: "SIN", arrivalAirport: "NRT", departureLocal: shown(day, "15:00"), arrivalLocal: shown(day, "23:00") }),
    };
  }
  async function connect(user: PressedUser, tripId: string, pair: object): Promise<string> {
    const r = await app.call("POST", `/api/trips/${tripId}/layover-connections`, user, pair);
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  /** One typed into the sheet, for the same six hours in Singapore. */
  async function typed(user: PressedUser, tripId: string, day: string): Promise<string> {
    const r = await app.call("POST", "/api/airport/sessions", user, { iata: "SIN", tripId, arrivalTime: iso(at(day, "01:00")), departureTime: iso(at(day, "07:00")), flightType: "international" });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  async function get(path: "today" | "pulse", tripId: string, user: PressedUser): Promise<Reply> {
    const r = await app.call("GET", `/api/trips/${tripId}/${path}`, user);
    assert.equal(r.status, 200, r.raw);
    return r;
  }
  const today = (tripId: string, user: PressedUser) => get("today", tripId, user);
  const people = async (...names: string[]) => Promise.all(names.map((n) => db.seedUser(n)));

  /** This person's Today has this layover as the current plan, as the row in the plan has it. */
  async function isIn(r: Reply, sessionId: string): Promise<void> {
    const row = await planRow(sessionId);
    assert.deepEqual(r.body.currentPlan, {
      id: row.id, title: row.title, category: "layover", status: row.status, startsAt: iso(Date.parse(row.starts_at)), endsAt: iso(Date.parse(row.ends_at)),
      locationName: row.location_name, layoverSessionId: sessionId,
    });
  }
  /** This person's Today knows of no layover at all: not by its name, its session or a plan that stands for it. */
  async function hearsOfNone(r: Reply, ...sessions: string[]): Promise<void> {
    assert.ok(!/layover (?:in|at)|layover_session|private plan/i.test(r.raw), r.raw);
    for (const id of sessions) for (const word of [id, (await planRow(id)).id]) assert.ok(!r.raw.includes(word), `names ${word}: ${r.raw}`);
  }

  it("D1 the middle of the trip: each traveller is in their own layover, the member without one is free, and as each ends Today is the trip's again", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana!, [bob!, cy!]);
    clock("12", "00:30");
    const pair = await flights(ana!, tripId, "12");
    const [anas, bobs] = [await connect(ana!, tripId, pair), await connect(bob!, tripId, pair)];
    for (const [who, session] of [[ana, anas], [bob, bobs]] as const) {
      const row = await planRow(session);
      assert.deepEqual([row.creator_id, row.status, row.plan_scope, row.location_is_private, Date.parse(row.starts_at), Date.parse(row.ends_at)], [who!.id, "confirmed", "solo", true, at("12", "01:00"), at("12", "07:00")]);
    }
    for (const who of [ana, bob, cy]) assert.equal((await today(tripId, who!)).body.currentPlan, null, "nobody has landed yet");

    clock("12", "03:00");
    const [forAna, forBob, forCy] = [await today(tripId, ana!), await today(tripId, bob!), await today(tripId, cy!)];
    await isIn(forAna, anas);
    await isIn(forBob, bobs);
    assert.deepEqual([forAna, forBob].map((r) => r.body.nowState.phase), ["ACTIVE_PLAN", "ACTIVE_PLAN"]);
    assert.ok(!forAna.raw.includes(bobs) && !forBob.raw.includes(anas), "neither hears of the other's");
    assert.deepEqual([forCy.body.nowState.phase, forCy.body.currentPlan, forCy.body.sensing.reasons], ["FREE_TIME", null, []]);
    await hearsOfNone(forCy, anas, bobs);

    // Ana ends hers at noon. Bob's goes on.
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${anas}?outcome=completed`, ana!)).status, 200);
    assert.equal((await planRow(anas)).status, "done");
    const free = await today(tripId, ana!);
    assert.deepEqual([free.body.nowState.phase, free.body.currentPlan], ["FREE_TIME", null]);
    await hearsOfNone(free, anas, bobs);
    await isIn(await today(tripId, bob!), bobs);

    // Bob's flight leaves. Nothing is written when that happens: the row is as it was.
    clock("12", "06:59");
    await isIn(await today(tripId, bob!), bobs);
    clock("12", "07:00");
    assert.equal((await planRow(bobs)).status, "confirmed");
    for (const who of [ana, bob, cy]) {
      const r = await today(tripId, who!);
      assert.deepEqual([r.body.nowState.phase, r.body.currentPlan], ["FREE_TIME", null], who!.handle);
      await hearsOfNone(r, anas, bobs);
    }
  });

  it("D2 the day before the trip, its first day and its last day: the layover is said, the phase is what it was, and the others hear nothing", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana!, [bob!, cy!]);
    for (const [day, phase] of [["09", null], ["10", "ARRIVAL_DAY"], ["14", "DEPARTURE_DAY"]] as const) {
      clock(day, "00:30");
      const [anas, bobs] = [await typed(ana!, tripId, day), await typed(bob!, tripId, day)];
      clock(day, "03:00");
      const [forAna, forBob, forCy] = [await today(tripId, ana!), await today(tripId, bob!), await today(tripId, cy!)];
      await isIn(forAna, anas);
      await isIn(forBob, bobs);
      for (const r of [forAna, forBob]) assert.deepEqual(r.body.nowState, forCy.body.nowState, `the ${day}th: the phase does not tell who is in a layover`);
      assert.deepEqual([forCy.body.nowState.phase, forCy.body.currentPlan], [phase, null], `the ${day}th`);
      await hearsOfNone(forCy, anas, bobs);
      clock(day, "07:00");
      for (const who of [ana, bob, cy]) {
        const r = await today(tripId, who!);
        assert.deepEqual([r.body.nowState.phase, r.body.currentPlan], [phase, null], `the ${day}th, after it, ${who!.handle}`);
        await hearsOfNone(r, anas, bobs);
      }
    }
  });

  it("D3 a stay across all the days: the traveller is in the layover and not at the hotel; for the others the stay goes on", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana!, [bob!, cy!]);
    await command(tripId, cy!, "ADD_PLAN", {
      title: "Ryokan in Asakusa", category: "accommodation", status: "confirmed", source_type: "manual", day_date: "2031-05-10",
      starts_at: "2031-05-10T15:00:00Z", ends_at: "2031-05-14T11:00:00Z", location_name: "Ryokan", lat: 35.71, lng: 139.79, location_is_private: false,
    });
    const stay = await one(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${tripId}'`);
    clock("12", "00:30");
    const anas = await typed(ana!, tripId, "12");
    clock("12", "03:00");
    const forAna = await today(tripId, ana!);
    await isIn(forAna, anas);
    assert.equal((await get("pulse", tripId, ana!)).body.context.locationBand, null, "and the pulse does not look around the ryokan for her");
    for (const who of [bob, cy]) {
      const r = await today(tripId, who!);
      assert.deepEqual([r.body.nowState.phase, r.body.currentPlan.id, r.body.currentPlan.layoverSessionId], ["ACTIVE_PLAN", stay.id, null], who!.handle);
      await hearsOfNone(r, anas);
      assert.equal((await get("pulse", tripId, who!)).body.context.locationBand?.from, "active_plan");
    }
    clock("12", "07:00");
    assert.equal((await today(tripId, ana!)).body.currentPlan.id, stay.id, "after it the stay is hers again too");
  });

  it("D4 a cancelled one, one taken out of the trip and one whose owner is gone are nobody's current plan; a row from before it said \"solo\" is still one person's", async () => {
    const [ana, bob, cy] = await people("ana", "bob", "cy");
    const tripId = await trip(ana!, [bob!, cy!]);
    const everybody = async (...sessions: string[]) => {
      for (const who of [ana, bob, cy]) {
        const r = await today(tripId, who!);
        assert.deepEqual([r.body.nowState.phase, r.body.currentPlan], ["FREE_TIME", null], who!.handle);
        await hearsOfNone(r, ...sessions);
      }
    };
    clock("12", "03:00");

    const cancelled = await typed(ana!, tripId, "12");
    await isIn(await today(tripId, ana!), cancelled);
    assert.equal((await app.call("DELETE", `/api/airport/sessions/${cancelled}`, ana!)).status, 200);
    assert.equal((await planRow(cancelled)).status, "cancelled");
    await everybody(cancelled);

    const moved = await typed(ana!, tripId, "12");
    await isIn(await today(tripId, ana!), moved);
    assert.equal((await app.call("PATCH", `/api/airport/sessions/${moved}`, ana!, { tripId: null })).status, 200);
    assert.notEqual((await planRow(moved)).removed_at, null);
    await everybody(moved);

    const older = await typed(ana!, tripId, "12");
    await db.exec(`UPDATE public.trip_plan_items SET plan_scope = 'all_crew' WHERE source_id = '${older}'`);
    await isIn(await today(tripId, ana!), older);
    for (const who of [bob, cy]) await hearsOfNone(await today(tripId, who!), older);

    // What the database does when an account is deleted (creator_id: ON DELETE SET NULL).
    await db.exec(`UPDATE public.trip_plan_items SET creator_id = NULL WHERE source_id = '${older}'`);
    await everybody(older);
  });

  it("D5 a layover whose place its owner shared with somebody is still not what that person is doing", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana!, [bob!]);
    clock("12", "03:00");
    const anas = await typed(ana!, tripId, "12");
    await db.exec(`INSERT INTO public.trip_private_anchor_shares (plan_item_id, trip_id, owner_id, member_id) VALUES ('${(await planRow(anas)).id}', '${tripId}', '${ana!.id}', '${bob!.id}')`);
    const r = await today(tripId, bob!);
    assert.deepEqual([r.body.nowState.phase, r.body.currentPlan], ["FREE_TIME", null]);
    await hearsOfNone(r, anas);
    await isIn(await today(tripId, ana!), anas);
    assert.deepEqual([(await get("pulse", tripId, bob!)).body.context.plans, (await get("pulse", tripId, ana!)).body.context.plans], [0, 1], "nor is it one of the plans his pulse looks at");
  });

  it("D6 what Compass is told about the day: a crew with a layover each leaves room for this person's own plans", async () => {
    const [cy, ...crew] = await people("cy", "ana", "bob", "dee", "eli", "fay");
    const tripId = await trip(cy!, crew);
    await command(tripId, cy!, "ADD_PLAN", { title: "Dinner in Ginza", category: "dining", status: "confirmed", source_type: "manual", day_date: "2031-05-12", starts_at: "2031-05-12T19:00:00Z", ends_at: "2031-05-12T21:00:00Z", location_is_private: false });
    clock("12", "00:30");
    const day = async (who: PressedUser) => {
      const r = await buildTripCompassTodayProjection(db.client, tripId, who.id, "2031-05-12");
      assert.ok(r.ok, JSON.stringify(r));
      return r.projection.items.map((i) => i.title);
    };
    const sessions: string[] = [];
    for (const who of crew) {
      sessions.push(await typed(who, tripId, "12"));
      assert.equal(Number((await one(`SELECT count(*)::int AS n FROM public.trip_plan_items WHERE trip_id = '${tripId}' AND day_date = '2031-05-12' AND removed_at IS NULL`)).n), 1 + sessions.length);
      assert.deepEqual(await day(cy!), ["Dinner in Ginza"], `${sessions.length} of the crew in a layover`);
    }
    assert.deepEqual(await day(crew[0]!), [(await planRow(sessions[0]!)).title, "Dinner in Ginza"], "and the owner has theirs in it");
  });

  it("D7 with layovers switched off the page of one does not open, so Today does not lead there and says what it said before", async () => {
    const [ana, bob] = await people("ana", "bob");
    const tripId = await trip(ana!, [bob!]);
    clock("10", "00:30");
    const first = await typed(ana!, tripId, "10");
    clock("12", "00:30");
    const middle = await typed(ana!, tripId, "12");
    const plansOn = async (day: string) => { clock(day, "03:00"); return [(await today(tripId, ana!)).body.currentPlan, (await today(tripId, bob!)).body.currentPlan]; };
    await db.setFlags({ airport_mode_enabled: false });
    try {
      assert.deepEqual((await app.call("GET", `/api/airport/sessions/${middle}/overview`, ana!)).body, { featureEnabled: false }, "what the page would get");
      const [hers, his] = await plansOn("12");
      assert.deepEqual([hers.id, hers.layoverSessionId, his], [(await planRow(middle)).id, null, null]);
      assert.deepEqual(await plansOn("10"), [null, null], "on the first day of a trip no plan was ever said");
    } finally { await db.setFlags(FLAGS_ON); }
    for (const [day, session] of [["10", first], ["12", middle]] as const) { clock(day, "03:00"); await isIn(await today(tripId, ana!), session); }
  });
});

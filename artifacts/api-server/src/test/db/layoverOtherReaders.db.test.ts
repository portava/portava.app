/**
 * The other readers of a trip's plan while somebody on the trip has a layover (census-trips TR425), against the REAL
 * MIGRATED SCHEMA, through the real supabase-js client and the real routers.
 *
 *   W1  two worlds: what a member without a layover is told, of the same trip, before anybody has one and after. The raw
 *       answers are compared, at five moments, for every reader; the only difference is the slot in the list of plans.
 *   W2  what the traveller is told, who must not lose the layover to that
 *   W3  how ready the trip is, on a day that has nothing but a layover; and whose proposals the next best action names
 *   B1  a booking is confirmed into the plan during a layover, by the rule of every other plan, or stays as it was
 *   B2  the same when something happens between its steps
 *
 * The clock of the process stands still at the moment a case is about. No provider is asked for anything: every request
 * that would leave this machine is refused.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/layoverOtherReaders.db.test.ts
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import https from "node:https";

import { runAutopilotCheck } from "../../compass/CompassAutopilotEngine.js";
import { evaluateSenseSignals } from "../../compass/CompassSenseEngine.js";
import { executeCompassTool } from "../../compass/CompassTools.js";
import { buildTripContextLines } from "../../compass/CompassTripContext.js";
import { executeTripCommand } from "../../domain/trips/commands/tripKernel.js";
import { buildTripCompassDisruptionPlanProjection } from "../../domain/trips/projections/TripCompassDisruptionPlanProjection.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

const FLAGS_ON = {
  airport_mode_enabled: true, trip_flight_segments_enabled: true, layover_flight_connections_enabled: true, trip_kernel_enabled: true,
  trip_operational_projections_enabled: true, trip_private_anchor_sharing_enabled: true, trip_readiness_enabled: true, reservation_import_enabled: true, COMPASS_ENABLED: true,
};
/** An instant in May, two years from now. The trip is in Tokyo from the 10th to the 14th; 03:00Z is noon there. */
const YEAR = new Date().getUTCFullYear() + 2, at = (day: string, hhmm: string) => Date.parse(`${YEAR}-05-${day}T${hhmm}:00Z`);
const iso = (ms: number) => new Date(ms).toISOString();
type Reads = Record<string, unknown>;

describe("the other readers of a plan, and the layovers in it", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let app: PressedApp;
  const [fetched, requested] = [globalThis.fetch, https.request];

  before(async () => {
    globalThis.fetch = (async () => { throw new Error("no provider is asked here"); }) as typeof fetch;
    (https as any).request = () => { throw new Error("no provider is asked here"); };
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([
      import("../../routes/trips.js"), import("../../routes/trips-expansion.js"), import("../../routes/tripDecisions.js"), import("../../routes/tripOffline.js"), import("../../routes/tripPostTrip.js"),
      import("../../routes/tripReadiness.js"), import("../../routes/tripReservations.js"), import("../../routes/telegraphSharedContext.js"), import("../../routes/dailyBrief.js"), import("../../server/trips/readRoutes/tripProjections.js"),
    ]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
    mock.timers.enable({ apis: ["Date"], now: at("09", "03:00") });
  });
  after(async () => {
    mock.timers.reset();
    globalThis.fetch = fetched; https.request = requested;
    await app?.close(); await db?.close();
  });

  const clock = (day: string, hhmm: string) => mock.timers.setTime(at(day, hhmm));
  const one = async (sql: string) => (await db.query<any>(sql))[0];
  const people = async (...names: string[]) => Promise.all(names.map((n) => db.seedUser(n)));

  async function command(tripId: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
    const r = await executeTripCommand(db.client, { commandId: randomUUID(), tripId, actorUserId: actor.id, expectedTripVersion: null, idempotencyKey: randomUUID(), type, payload } as any);
    assert.ok(r.ok, `${type}: ${JSON.stringify(r)}`);
    return (r as any).result;
  }
  async function newTrip(owner: PressedUser, crew: PressedUser[], zone = "Asia/Tokyo"): Promise<string> {
    const id = randomUUID();
    clock("09", "03:00");
    await command(id, owner, "CREATE_TRIP", { title: "Tokyo", destination_city: "Tokyo", destination_country: "JP", start_date: `${YEAR}-05-10`, end_date: `${YEAR}-05-14` });
    await db.exec(`UPDATE public.trips SET timezone = '${zone}', status = 'active' WHERE id = '${id}'`);
    for (const p of crew) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${p.id}', 'member', 'accepted')`);
    await db.exec(`INSERT INTO public.message_threads (id, thread_type, trip_id) VALUES ('${id}', 'trip', '${id}')`);
    for (const p of [owner, ...crew]) await db.exec(`INSERT INTO public.message_thread_members (thread_id, user_id) VALUES ('${id}', '${p.id}') ON CONFLICT DO NOTHING`);
    return id;
  }
  const add = async (tripId: string, who: PressedUser, title: string, day: string, from: string, to: string, over: Record<string, unknown> = {}): Promise<string> => (await command(tripId, who, "ADD_PLAN", {
    title, category: "activity", status: "confirmed", source_type: "manual", day_date: `${YEAR}-05-${day}`, starts_at: iso(at(day, from)), ends_at: iso(at(day, to)), location_is_private: false, override_conflicts: true, ...over,
  })).id;
  /** Typed into the sheet by its traveller, in Singapore. Answers its row in the plan. */
  async function layover(who: PressedUser, tripId: string, day: string, from = "01:00", to = "07:00"): Promise<any> {
    const r = await app.call("POST", "/api/airport/sessions", who, { iata: "SIN", tripId, arrivalTime: iso(at(day, from)), departureTime: iso(at(day, to)), flightType: "international" });
    assert.equal(r.status, 201, r.raw);
    const row = await one(`SELECT * FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${r.body.session.id}'`);
    assert.deepEqual([row.creator_id, row.status, row.location_is_private, Date.parse(row.starts_at), Date.parse(row.ends_at)], [who.id, "confirmed", true, at(day, from), at(day, to)]);
    return row;
  }
  async function get(path: string, who: PressedUser, method = "GET", body?: unknown): Promise<Reply> {
    const r = await app.call(method, `/api${path}`, who, body);
    assert.equal(r.status, 200, `${method} ${path}: ${r.raw}`);
    return r;
  }

  /** Everything that one person is told of the trip at this moment, as it is sent. */
  async function told(who: PressedUser, tripId: string, day: string): Promise<Reads> {
    const out: Reads = {};
    for (const path of ["telegraph-context", "context", "route-chain", "closeout", "memory-candidates", "lifecycle", "decisions", "readiness?refresh=1", "next-best-action", "offline-bundle", "timeline"]) {
      out[path] = (await get(`/trips/${tripId}/${path}`, who)).body;
    }
    out["trip-context"] = (await get(`/threads/${tripId}/trip-context`, who)).body;
    out["daily-brief"] = (await get(`/trips/${tripId}/daily-brief/refresh`, who, "POST", { date: `${YEAR}-05-${day}` })).body.brief;
    for (const tool of ["get_current_trip", "check_trip_conflicts", "get_route_chain"]) out[tool] = await (executeCompassTool as any)(db.client, who.id, null, tool, { startDate: `${YEAR}-05-11`, endDate: `${YEAR}-05-13` });
    out["the lines Compass is given"] = await buildTripContextLines(db.client, who.id);
    out["the places whose news concern the day"] = await buildTripCompassDisruptionPlanProjection(db.client, tripId, who.id, `${YEAR}-05-${day}`);
    const nudges = await evaluateSenseSignals(db.client, who.id, { nowMs: Date.now(), hourUtc: 12 });
    out["the nudges"] = [nudges.candidates, nudges.failedSources];
    return out;
  }
  /**
   * What is new with every read or with every command: the number of a decision record, the version of the trip, the
   * signature over both, and the key by which the server keeps a brief. Everything else is compared as it was sent.
   */
  const EVERY_READ = new Set(["decisionId", "windowsDecisionId", "sourceTripVersion", "healthSourceTripVersion", "freedomSourceTripVersion", "version", "signature", "privatePlanAccessKey"]);
  const raw = (value: unknown): string => JSON.stringify(value, (key, v) => (EVERY_READ.has(key) ? undefined : typeof v === "string" ? v.replace(/\bversion \d+/g, "version N").replace(/\bdecision [0-9a-f-]{36}/g, "decision N") : v), 1);
  /** The two answers that list the plan itself keep the slot of every private item, which they had before (OD-TRIP-3). Taken out, and with it the count of the list. */
  function withoutSlots(path: string, body: any, slots: ReadonlySet<string>): unknown {
    const kept = (rows: any[]) => rows.filter((p) => !slots.has(p.id));
    if (path === "offline-bundle") return { ...body, bundle: { ...body.bundle, contents: { ...body.bundle.contents, plans: kept(body.bundle.contents.plans) } } };
    if (path === "timeline") return { ...body, itemCount: undefined, days: body.days.map((d: any) => ({ ...d, items: kept(d.items) })) };
    return body;
  }

  it("W1 two worlds: a member without a layover is told, word for word, what was said before anybody had one", async () => {
    const [bob, ana, cy, dee] = await people("bob", "ana", "cy", "dee");
    const trip = await newTrip(bob!, [ana!, cy!, dee!]);
    await add(trip, bob!, "Shrine walk", "11", "10:00", "12:00", { lat: 35.67, lng: 139.7, location_name: "Meiji shrine" });
    await add(trip, ana!, "Tea house", "12", "13:00", "14:00", { lat: 35.68, lng: 139.75, location_name: "Tea house" });
    await add(trip, bob!, "Dinner in Ginza", "12", "19:00", "21:00", { category: "dining", lat: 35.67, lng: 139.76, location_name: "Ginza" });
    await add(trip, cy!, "Museum", "13", "10:00", "12:00", { lat: 35.72, lng: 139.77, location_name: "Ueno" });
    await command(trip, bob!, "ADD_DECISION_TASK", { type: "booking", deadline_at: iso(at("12", "00:00")), consequence: "high" });

    const MOMENTS = [["11", "03:00", "the day before"], ["12", "00:30", "half an hour before"], ["12", "03:00", "while they last"], ["12", "08:00", "after them"], ["16", "03:00", "after the trip"]] as const;
    const readAll = async (who: PressedUser, prepare: (day: string) => Promise<unknown> = async () => {}) => {
      const all: Reads[] = [];
      for (const [day, hhmm] of MOMENTS) { clock(day, hhmm); await prepare(day); all.push(await told(who, trip, day)); }
      return all;
    };
    const status = (to: string) => db.exec(`UPDATE public.trip_plan_items SET status = '${to}' WHERE trip_id = '${trip}' AND source_type = 'layover_session'`);
    await readAll(bob!); // readiness says what the score was the last time, so there has to be a last time
    const [bobs, again, cys] = [await readAll(bob!), await readAll(bob!), await readAll(cy!)];
    const names = Object.keys(bobs[0]!);
    for (const [i] of MOMENTS.entries()) for (const name of names) assert.equal(raw(again[i]![name]), raw(bobs[i]![name]), `CONTROL: ${name} says the same twice`);

    // Ana's as it is written today, Cy's shared with Bob by name, Dee's as rows were before they said "solo".
    clock("10", "03:00");
    const rows = [await layover(ana!, trip, "12"), await layover(cy!, trip, "12"), await layover(dee!, trip, "12")];
    await db.exec(`INSERT INTO public.trip_private_anchor_shares (plan_item_id, trip_id, owner_id, member_id) VALUES ('${rows[1].id}', '${trip}', '${cy!.id}', '${bob!.id}')`);
    await db.exec(`UPDATE public.trip_plan_items SET plan_scope = 'all_crew' WHERE id = '${rows[2].id}'`);
    const slots = new Set(rows.map((r) => String(r.id)));
    const over = (day: string) => status(day === "16" ? "done" : "confirmed"); // and all three were ended by their travellers

    const now = await readAll(bob!, over);
    for (const [i, [, , when]] of MOMENTS.entries()) {
      for (const name of names) assert.equal(raw(withoutSlots(name, now[i]![name], slots)), raw(withoutSlots(name, bobs[i]![name], slots)), `${when}, ${name}`);
      const listed = (now[i]!["offline-bundle"] as any).bundle.contents.plans.filter((p: any) => slots.has(p.id)).map((p: any) => p.title).sort();
      assert.deepEqual(listed, [rows[1].title, "Private plan", "Private plan"], "CONTROL: they are in the plan, and one is shown to him by its name");
    }
    const [hers, differs] = [await readAll(cy!, over), new Set<string>()];
    for (const [i] of MOMENTS.entries()) for (const name of names) if (raw(hers[i]![name]) !== raw(cys[i]![name])) differs.add(name);
    // Three of them know of no layover, not even one's own: of a trip there is one readiness, no layover hangs on what the
    // crew decides, and none has a place in the catalogue whose news could concern it.
    const nobodys = ["decisions", "next-best-action", "readiness?refresh=1", "the places whose news concern the day"];
    assert.deepEqual([...differs].sort(), names.filter((name) => !nobodys.includes(name)).sort(), "CONTROL: each of the others tells the traveller of their own");
  });

  it("W6 somebody else's layover does not make a day's brief look out of date; one's own does, and so does a plan of the crew", async () => {
    const [bob, ana] = await people("bob", "ana");
    const trip = await newTrip(bob!, [ana!]);
    const dinner = await add(trip, bob!, "Dinner in Ginza", "12", "19:00", "21:00");
    clock("11", "03:00");
    const row = await layover(ana!, trip, "12");
    const changed = (id: string, hhmm: string) => db.exec(`UPDATE public.trip_plan_items SET updated_at = '${iso(at("11", hhmm))}' WHERE id = '${id}'`);
    for (const id of [row.id, dinner]) await changed(id, "02:00");
    for (const who of [bob!, ana!]) await get(`/trips/${trip}/daily-brief/refresh`, who, "POST", { date: `${YEAR}-05-12` });
    const outOfDate = async (who: PressedUser) => (await get(`/trips/${trip}/daily-brief?date=${YEAR}-05-12`, who)).body.brief.isStale;
    clock("11", "05:00");
    assert.deepEqual([await outOfDate(bob!), await outOfDate(ana!)], [false, false]);
    await changed(row.id, "04:00");
    assert.deepEqual([await outOfDate(bob!), await outOfDate(ana!)], [false, true]);
    await changed(dinner, "04:00");
    assert.equal(await outOfDate(bob!), true);
  });

  it("W2 the traveller is in the layover while it lasts, and it holds the plans inside it", async () => {
    const [ana, bob] = await people("ana", "bob");
    const trip = await newTrip(ana!, [bob!], "UTC");
    await add(trip, ana!, "Ryokan in Asakusa", "10", "15:00", "16:00", { category: "accommodation", ends_at: iso(at("14", "11:00")) });
    clock("11", "03:00");
    const mine = await layover(ana!, trip, "12", "06:00", "16:00");
    await add(trip, ana!, "Lunch", "12", "12:00", "13:00");
    await add(trip, ana!, "Dinner", "12", "18:00", "19:00");
    const seen = async (who: PressedUser, day: string, hhmm: string) => {
      clock(day, hhmm);
      const all = await told(who, trip, day) as any;
      return {
        chat: [all["telegraph-context"].currentPlan?.title ?? null, all["telegraph-context"].nextPlan?.title ?? null], phone: all["offline-bundle"].bundle.contents.activePlan?.title ?? null,
        crewChat: all["trip-context"].next?.title ?? null, free: all["daily-brief"].openWindows.map((w: any) => `${w.startTime}-${w.endTime}`), nudged: all["the nudges"][0].some((c: any) => c.type === "free_time_block"),
        tomorrow: all["the lines Compass is given"].find((l: string) => l.startsWith("Tomorrow:")) ?? null,
      };
    };
    const [eve, during, after] = [await seen(ana!, "11", "20:00"), await seen(ana!, "12", "14:00"), await seen(ana!, "12", "16:00")];
    assert.deepEqual([eve.chat, eve.phone, eve.crewChat, eve.tomorrow], [["Ryokan in Asakusa", mine.title], mine.title, mine.title, "Tomorrow: 3 planned item(s)."]);
    assert.deepEqual([during.chat, during.phone, during.nudged], [[mine.title, "Dinner"], mine.title, false]);
    assert.deepEqual([after.chat, after.phone], [["Ryokan in Asakusa", "Dinner"], "Dinner"], "her flight has left");
    assert.deepEqual(during.free, ["16:00-18:00", "19:00-22:00"], "her afternoon is not free after the lunch: the layover lasts until four");
    const bobs = await seen(bob!, "12", "14:00");
    assert.deepEqual([bobs.chat, bobs.phone, bobs.free, (await seen(bob!, "11", "20:00")).tomorrow], [["Ryokan in Asakusa", "Dinner"], "Dinner", ["09:00-12:00", "13:00-18:00", "19:00-22:00"], "Tomorrow: 2 planned item(s)."]);
  });

  it("W3 a day with nothing but a layover is an open day of the trip, and a proposal about one is told to its owner alone", async () => {
    const [ana, bob] = await people("ana", "bob");
    const trip = await newTrip(ana!, [bob!]);
    for (const day of ["10", "11", "13", "14"]) await add(trip, bob!, `Walk on the ${day}th`, day, "10:00", "11:00");
    clock("11", "03:00");
    const open = async (who: PressedUser) => (await get(`/trips/${trip}/readiness?refresh=1`, who)).body.items.filter((i: any) => i.dedupeKey === "plan:gaps" || i.category === "plan").map((i: any) => i.title);
    const row = await layover(ana!, trip, "12");
    for (const who of [ana!, bob!]) assert.deepEqual(await open(who), ["1 open day: May 12"], who.handle);
    await add(trip, ana!, "Late lunch", "12", "15:30", "17:00"); // 06:30Z to 08:00Z on the trip's clock: past the end of the layover
    for (const who of [ana!, bob!]) assert.deepEqual(await open(who), [], "CONTROL: a plan of the crew covers it");

    const run = await runAutopilotCheck(db.client, trip, ana!.id);
    assert.ok(run.issues.some((i) => i.reason.includes(row.title)), `CONTROL: there is a proposal that names the layover: ${JSON.stringify(run)}`);
    const [hers, his] = [await get(`/trips/${trip}/next-best-action`, ana!), await get(`/trips/${trip}/next-best-action`, bob!)];
    assert.ok(hers.raw.includes(row.title.replaceAll('"', '\\"')), hers.raw);
    assert.doesNotMatch(his.raw, /layover|Singapore|SIN\b|Late lunch|proposed fix/i);
  });

  // ── B: bookings ────────────────────────────────────────────────────────────

  /** Hours of the 12th. The trip is on UTC here, so an hour typed in the plan is the instant it names. */
  const h = (hour: number) => iso(at("12", "00:00") + hour * 3_600_000);
  const hours = (r: any) => [r.starts_at, r.ends_at].map((t) => (Date.parse(t) - at("12", "00:00")) / 3_600_000);
  const booking = (id: string) => one(`SELECT * FROM public.trip_reservations WHERE id = '${id}'`);
  const plans = (tripId: string) => db.query<any>(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${tripId}' AND removed_at IS NULL ORDER BY starts_at, title`);
  const planned = async (tripId: string, id: string) => (await plans(tripId)).filter((p) => p.source_id === id).map((p) => [p.title, p.status, hours(p)]);
  /** Everything a refusal must leave alone. */
  const held = async (tripId: string, id: string) => [await plans(tripId), await booking(id), await one(`SELECT version FROM public.trips WHERE id = '${tripId}'`), await one(`SELECT count(*)::int AS n FROM public.trip_events WHERE trip_id = '${tripId}'`)];
  /** One that waits to be confirmed, as an imported one does. */
  async function book(tripId: string, who: PressedUser, title: string, from: number, to: number): Promise<any> {
    const r = await app.call("POST", `/api/trips/${tripId}/reservations`, who, { type: "activity", title, startsAt: h(from), endsAt: h(to) });
    assert.equal(r.status, 201, r.raw);
    await db.exec(`UPDATE public.trip_reservations SET status = 'pending_confirm' WHERE id = '${r.body.reservation.id}'`);
    return booking(r.body.reservation.id);
  }
  const form = (b: any, from: number, to: number) => ({ addToPlan: true, reviewed: { version: Number(b.version), title: b.title, type: "activity", startsAt: h(from), endsAt: h(to) } });
  const confirm = (tripId: string, who: PressedUser, b: any, body: unknown, headers: Record<string, string> = {}) => app.call("POST", `/api/trips/${tripId}/reservations/${b.id}/confirm`, who, body, headers);
  /** Ana's layover from six to four, and a trip on UTC. */
  async function during(): Promise<{ trip: string; ana: PressedUser; bob: PressedUser }> {
    const [ana, bob] = await people("ana", "bob");
    const trip = await newTrip(ana!, [bob!], "UTC");
    clock("11", "03:00");
    await layover(ana!, trip, "12", "06:00", "16:00");
    return { trip, ana: ana!, bob: bob! };
  }

  it("B1 a booking is confirmed into the plan during a layover by the rule of every other plan, or stays as it was", async () => {
    const { trip, ana, bob } = await during();
    const [lesson, tour] = [await book(trip, bob, "Cooking class", 9, 10), await book(trip, ana, "City tour", 11, 12)];
    for (const [who, b, from, to] of [[bob, lesson, 9, 10], [ana, tour, 11, 12]] as const) {
      const r = await confirm(trip, who, b, form(b, from, to));
      assert.equal(r.status, 200, r.raw);
      assert.deepEqual([r.body.reservation.status, r.body.planItem.source_id, (await booking(b.id)).status], ["confirmed", b.id, "confirmed"], r.raw);
      assert.deepEqual(await planned(trip, b.id), [[b.title, "confirmed", [from, to]]]);
      assert.equal(Number(r.body.tripVersion), Number((await one(`SELECT version FROM public.trips WHERE id = '${trip}'`)).version));
      assert.doesNotMatch(r.raw, /overrid|conflict|layover/i, "and nobody is told what was in the way");
    }
    const moved = await confirm(trip, bob, lesson, form(await booking(lesson.id), 9.5, 10.5));
    assert.equal(moved.status, 200, moved.raw);
    assert.deepEqual([hours(await booking(lesson.id)), await planned(trip, lesson.id)], [[9.5, 10.5], [["Cooking class", "moved", [9.5, 10.5]]]], "a review half an hour later moves its plan with it, once");

    const refused: Array<[string, PressedUser, string, number, number, Record<string, string>]> = [
      ["past the end of her own layover", ana, "Late lunch", 15, 17, {}], ["over the tour, an ordinary plan", bob, "Second class", 11.5, 13, {}],
      ["a booking that was called off", bob, "Called off", 8, 9, {}], ["at a version that the trip no longer has", bob, "Third class", 8, 9, { "if-match": "1" }],
    ];
    for (const [why, who, title, from, to, headers] of refused) {
      const b = await book(trip, who, title, from, to);
      if (title === "Called off") await db.exec(`UPDATE public.trip_reservations SET status = 'cancelled' WHERE id = '${b.id}'`);
      const before = await held(trip, b.id);
      const r = await confirm(trip, who, b, form(await booking(b.id), from, to), headers);
      assert.equal(r.status, 409, `${why}: ${r.raw}`);
      assert.deepEqual(await held(trip, b.id), before, `${why}: nothing was written`);
      assert.doesNotMatch(r.raw, /layover/i);
    }
  });

  /** Runs `between` before the nth call of this database function. Answers what it answers instead, when it answers. */
  async function meanwhile<T>(fn: string, nth: number, between: () => Promise<unknown>, work: () => Promise<T>): Promise<T> {
    const rpc = db.client.rpc; let calls = 0;
    db.client.rpc = (name: string, args: unknown, ...rest: unknown[]) => {
      if (name !== fn || ++calls !== nth) return rpc.call(db.client, name, args, ...rest);
      return (async () => (await between()) ?? rpc.call(db.client, name, args, ...rest))();
    };
    try { return await work(); } finally { db.client.rpc = rpc; assert.ok(calls >= nth, `${fn} was called ${calls} times`); }
  }
  const CONFIRM = "trip_confirm_reviewed_reservation";

  it("B2 a step that fails leaves a booking that can be confirmed again, and never a plan without its booking or a booking without its plan", async () => {
    const { trip, ana, bob } = await during();

    // Somebody plans something at that hour in the same moment: refused as for everybody, and accepted once it is gone.
    const lesson = await book(trip, bob, "Cooking class", 9, 10);
    let tour = "";
    const untouched = await booking(lesson.id);
    const refused = await meanwhile("trip_kernel_execute", 1, async () => { tour = await add(trip, ana, "Tour", "12", "09:30", "11:00"); }, () => confirm(trip, bob, lesson, form(lesson, 9, 10)));
    assert.equal(refused.status, 409, refused.raw);
    assert.deepEqual([await planned(trip, lesson.id), await booking(lesson.id)], [[], untouched]);
    await command(trip, ana, "REMOVE_PLAN", { item_id: tour });
    assert.equal((await confirm(trip, bob, lesson, form(lesson, 9, 10))).status, 200);
    assert.deepEqual(await planned(trip, lesson.id), [["Cooking class", "confirmed", [9, 10]]]);

    // The connection breaks before the booking is confirmed: the same form, sent again, finishes it. There is one plan.
    const museum = await book(trip, bob, "Museum", 7, 8);
    const broken = await meanwhile(CONFIRM, 2, async () => ({ data: null, error: { message: "connection lost" } }), () => confirm(trip, bob, museum, form(museum, 7, 8)));
    assert.equal(broken.status, 503, broken.raw);
    assert.deepEqual(await booking(museum.id), museum);
    const retried = await confirm(trip, bob, museum, form(museum, 7, 8));
    assert.equal(retried.status, 200, retried.raw);
    assert.deepEqual([(await booking(museum.id)).status, await planned(trip, museum.id)], ["confirmed", [["Museum", "confirmed", [7, 8]]]]);

    // The booking itself is changed in that moment: a new plan is taken out again, and a moved one goes back.
    const change = (id: string) => () => db.exec(`UPDATE public.trip_reservations SET title = title || ' (changed)' WHERE id = '${id}'`);
    const boat = await book(trip, bob, "Boat", 12, 13);
    const late = await meanwhile(CONFIRM, 2, change(boat.id), () => confirm(trip, bob, boat, form(boat, 12, 13)));
    assert.deepEqual([late.status, await planned(trip, boat.id), (await booking(boat.id)).title], [409, [], "Boat (changed)"], late.raw);
    const before = (await plans(trip)).find((p) => p.source_id === museum.id);
    const again = await meanwhile(CONFIRM, 2, change(museum.id), async () => confirm(trip, bob, museum, form(await booking(museum.id), 7.5, 8.5)));
    assert.equal(again.status, 409, again.raw);
    const { version: _was, updated_at: _then, ...back } = (await plans(trip)).find((p) => p.source_id === museum.id);
    const { version: _is, updated_at: _now, ...was } = before;
    assert.deepEqual(back, was, "at its old hours, in its old state");
  });
});

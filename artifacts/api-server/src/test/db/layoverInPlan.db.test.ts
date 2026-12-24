/**
 * census-trips TR425, "Layover nested in journey": one person's layover in the plan of everybody, against the REAL
 * MIGRATED SCHEMA, through the real supabase-js client and the real routers, with the Trip Kernel on.
 *
 *   K  what may be added and moved while a layover is in the plan   (domain/trips/commands/layoverOverlap.ts)
 *   T  the conflicts and warnings of the timeline and the plan list, for each person who reads them
 *   P  the impact of a change that is not made yet
 *   C  the plan that Compass compares, and the free time that the daily brief names
 *
 * EVERY CASE READS THE ROWS BACK: after an acceptance the plan is there once, with its hours; after a refusal the trip
 * holds what it held before, its version included.
 *
 * The trip is on UTC where nothing else is said, so an hour typed in the plan is the instant it names. K15 and T6 are
 * about the trips where it is not.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=<throwaway server> PRESSED_BASE=production-20261023 \
 *   node --import tsx/esm --test src/test/db/layoverInPlan.db.test.ts
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { detectTimingConflicts, fetchPlanItems } from "../../compass/CompassAutopilotEngine.js";
import { executeTripCommand, readTripCommandRejectedTotal, type TripCommandType, type TripKernelResult } from "../../domain/trips/commands/tripKernel.js";
import { buildTripCompassDayPlanProjection } from "../../domain/trips/projections/TripCompassPlanProjection.js";
import { loadImpactState } from "../../domain/trips/services/TripImpactState.js";
import { buildDailyBrief } from "../../lib/dailyBriefEngine.js";
import { fetchBriefData } from "../../routes/dailyBrief.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp, type Reply } from "./pressedLayoverApp.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

const H = 3_600_000;
const FLAGS_ON = {
  airport_mode_enabled: true, layover_plans_enabled: true, layover_flight_connections_enabled: true, trip_flight_segments_enabled: true,
  trip_kernel_enabled: true, trip_operational_projections_enabled: true,
};
interface PlanRow { id: string; title: string; status: string; source_type: string; creator_id: string; starts_at: string; ends_at: string | null; version: number }

describe("TR425: a layover in the shared plan of a trip", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb; let app: PressedApp;
  let ana: PressedUser, bob: PressedUser, cy: PressedUser;
  const day = new Date(Date.now() + 48 * H).toISOString().slice(0, 10);
  /** That hour of the day, in UTC. 25.5 is half past one the next morning. */
  const at = (hour: number) => new Date(Date.parse(`${day}T00:00:00Z`) + hour * H).toISOString();
  const hours = (r: { starts_at: string; ends_at: string | null }) => [r.starts_at, r.ends_at].map((t) => (t === null ? null : (Date.parse(t.replace(" ", "T").replace(/\+00$/, "Z")) - Date.parse(`${day}T00:00:00Z`)) / H));

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([import("../../routes/trips.js"), import("../../server/trips/readRoutes/tripProjections.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => m.default) });
  });
  beforeEach(async () => { [ana, bob, cy] = [await db.seedUser("ana"), await db.seedUser("bob"), await db.seedUser("cy")]; });
  after(async () => { await app?.close(); await db?.close(); });

  // ── the trip, as the app fills it ──────────────────────────────────────────

  async function command(who: PressedUser, tripId: string, type: TripCommandType, payload: Record<string, unknown>, over: Record<string, unknown> = {}): Promise<TripKernelResult> {
    return executeTripCommand(db.client, { tripId, actorUserId: who.id, actorRole: "user", commandId: randomUUID(), idempotencyKey: randomUUID(), type, payload, ...over });
  }
  async function newTrip(owner: PressedUser, members: PressedUser[], zone = "UTC"): Promise<string> {
    const id = randomUUID();
    assert.ok((await command(owner, id, "CREATE_TRIP", { title: "Two weeks away", destination_city: "Singapore", destination_country: "SG" })).ok);
    await db.exec(`UPDATE public.trips SET timezone = '${zone}' WHERE id = '${id}'`);
    for (const m of members) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${m.id}', 'member', 'accepted') ON CONFLICT DO NOTHING`);
    return id;
  }
  /** A layover typed by its traveller for this trip. Answers its row in the plan. */
  async function layover(who: PressedUser, tripId: string, from: number, to: number): Promise<PlanRow> {
    const r = await app.call("POST", "/api/airport/sessions", who, { iata: "SIN", tripId, arrivalTime: at(from), departureTime: at(to), flightType: "international", immigrationRequired: true });
    assert.equal(r.status, 201, r.raw);
    const [row] = await db.query<PlanRow>(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${tripId}' AND source_type = 'layover_session' AND source_id = '${r.body.session.id}'`);
    assert.ok(row, "the layover is in the plan");
    assert.deepEqual([row.status, row.creator_id, hours(row)], ["confirmed", who.id, [from, to]]);
    return row;
  }
  /** A plan as the plan form sends it. */
  const add = (who: PressedUser, tripId: string, title: string, from: number, to: number | null, over: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Reply> =>
    app.call("POST", `/api/trips/${tripId}/plan/items`, who, { title, category: "activity", dayDate: day, startsAt: at(from), ...(to === null ? {} : { endsAt: at(to) }), ...over }, headers);
  const move = (who: PressedUser, tripId: string, itemId: string, from: number, to: number, headers: Record<string, string> = {}): Promise<Reply> =>
    app.call("PATCH", `/api/trips/${tripId}/plan/items/${itemId}`, who, { startsAt: at(from), endsAt: at(to) }, headers);
  /** Puts an ordinary plan there whatever is in the way, as a client that names the override could. */
  async function put(who: PressedUser, tripId: string, title: string, from: number, to: number | null, status = "confirmed"): Promise<string> {
    const r = await command(who, tripId, "ADD_PLAN", { title, status, category: "activity", source_type: "manual", day_date: day, starts_at: at(from), ends_at: to === null ? null : at(to), location_is_private: false, override_conflicts: true });
    assert.ok(r.ok, JSON.stringify(r));
    return r.result.id;
  }

  // ── what the trip holds ────────────────────────────────────────────────────

  const plans = (tripId: string) => db.query<PlanRow>(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${tripId}' AND removed_at IS NULL ORDER BY starts_at, title`);
  const named = async (tripId: string, title: string) => (await plans(tripId)).filter((p) => p.title === title);
  const version = async (tripId: string) => Number((await db.query<{ version: number }>(`SELECT version FROM public.trips WHERE id = '${tripId}'`))[0]!.version);
  const receipts = async (tripId: string, key: string) => (await db.query(`SELECT 1 FROM public.trip_command_receipts WHERE trip_id = '${tripId}' AND idempotency_key = '${key}'`)).length;
  /** Everything a refusal must leave alone. */
  const held = async (tripId: string) => ({ version: await version(tripId), plans: await plans(tripId), events: (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.trip_events WHERE trip_id = '${tripId}'`))[0]!.n });
  const rejected = () => { const t = readTripCommandRejectedTotal(); return { conflict: t.TRIP_TEMPORAL_CONFLICT ?? 0, version: t.TRIP_VERSION_CONFLICT ?? 0 }; };

  /** The same work, and what it left behind: refused, nothing written, one refusal counted. */
  async function refuses(tripId: string, work: () => Promise<Reply>, why: string): Promise<Reply> {
    const [before, counted] = [await held(tripId), rejected()];
    const r = await work();
    assert.ok(r.status >= 400, `${why}: ${r.status} ${r.raw}`);
    assert.deepEqual(await held(tripId), before, `${why}: the trip is as it was`);
    assert.deepEqual(rejected(), { conflict: counted.conflict + 1, version: counted.version }, `${why}: one refusal, and the one that was given`);
    return r;
  }
  async function accepts(tripId: string, title: string, work: () => Promise<Reply>, expected: [number, number | null], why: string): Promise<Reply> {
    const counted = rejected();
    const r = await work();
    assert.ok(r.status === 200 || r.status === 201, `${why}: ${r.status} ${r.raw}`);
    const rows = await named(tripId, title);
    assert.deepEqual(rows.map(hours), [expected], `${why}: it is in the plan, once, at its hours`);
    assert.deepEqual(rejected(), counted, `${why}: a refusal that was resolved is not counted`);
    return r;
  }

  /** Runs `between` before the command is sent for the second, third … time, and counts how often it was sent. */
  async function whileLookedAt<T>(between: (time: number) => Promise<unknown>, work: () => Promise<T>): Promise<{ result: T; sent: number }> {
    const rpc = db.client.rpc; let sent = 0; let mine = false;
    db.client.rpc = (fn: string, args: unknown, ...rest: unknown[]) => {
      if (fn !== "trip_kernel_execute" || mine) return rpc.call(db.client, fn, args, ...rest);
      const time = sent++;
      return (async () => {
        if (time > 0) { mine = true; try { await between(time); } finally { mine = false; } }
        return rpc.call(db.client, fn, args, ...rest);
      })();
    };
    try { const result = await work(); return { result, sent }; } finally { db.client.rpc = rpc; }
  }

  // ── K: the commands ────────────────────────────────────────────────────────

  it("K1 somebody else on the trip adds a plan during a layover", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 6, 16);
    const r = await accepts(trip, "Museum", () => add(bob, trip, "Museum", 9, 11), [9, 11], "during ana's layover");
    assert.equal(r.body.title, "Museum");
    assert.doesNotMatch(r.raw, /overrid|conflict|layover/i, "and he is not told whose hours these are");
    assert.deepEqual((await plans(trip)).find((p) => p.id === row.id), row, "the layover is untouched");
    await accepts(trip, "Whole day", () => add(bob, trip, "Whole day", 5, 20), [5, 20], "around the whole of it");
  });

  it("K2 somebody else on the trip moves a plan into a layover", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const { body } = await add(bob, trip, "Dinner", 19, 20);
    await accepts(trip, "Dinner", () => move(bob, trip, body.id, 15, 17), [15, 17], "over the end of ana's layover");
    assert.equal(Number((await named(trip, "Dinner"))[0]!.version), 1, "moved once");
  });

  it("K3 the traveller adds and moves stops inside the layover, its first and its last minute included", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    await accepts(trip, "Lunch", () => add(ana, trip, "Lunch", 12, 13), [12, 13], "in the middle");
    await accepts(trip, "Gardens", () => add(ana, trip, "Gardens", 6, 8), [6, 8], "from the first minute");
    const last = await accepts(trip, "Shops", () => add(ana, trip, "Shops", 14, 16), [14, 16], "to the last minute");
    await accepts(trip, "Shops", () => move(ana, trip, last.body.id, 9, 11), [9, 11], "moved within it");
    await accepts(trip, "Nap", () => add(ana, trip, "Nap", 6, 16), [6, 16], "for the whole of it");
    const tea = (await add(ana, trip, "Tea", 14, 14.5, { status: "confirmed" })).body.id;
    await accepts(trip, "Tea", () => move(ana, trip, tea, 14.25, 15), [14.25, 15], "a confirmed stop is not in its own way");
  });

  it("K4 a plan of the traveller that begins before the layover or runs past its end is still refused", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const told = await refuses(trip, () => add(ana, trip, "Late lunch", 15, 17), "past the end: the flight leaves first");
    assert.deepEqual([told.status, told.body], [409, { error: "conflict", message: "Something in this trip is already fixed at that time. Choose another time.", reason: "TRIP_TEMPORAL_CONFLICT" }], "in words that say what is wrong");
    await refuses(trip, () => add(ana, trip, "Early walk", 5, 7), "from before it");
    await refuses(trip, () => add(ana, trip, "Whole day", 5, 17), "around it");
    const { body } = await add(ana, trip, "Dinner", 19, 20);
    await refuses(trip, () => move(ana, trip, body.id, 15.5, 16.5), "moved over the end");
    await accepts(trip, "Breakfast", () => add(ana, trip, "Breakfast", 5, 6), [5, 6], "it ends as the layover begins");
  });

  it("K5 an ordinary confirmed plan in the way still refuses, for everybody, also when a layover is in the way too", async () => {
    const trip = await newTrip(ana, [bob]);
    await put(bob, trip, "Tour", 8, 9);      // begins after the layover: the database names the layover, not this one
    await put(bob, trip, "Ferry", 4, 5.5);   // begins before it
    await db.exec(`UPDATE public.trip_plan_items SET removed_at = now() WHERE id = '${await put(bob, trip, "Taken out", 12, 13)}'`);
    await layover(ana, trip, 5, 16);
    await refuses(trip, () => add(bob, trip, "Museum", 8.5, 10), "the tour, which the refusal does not name");
    await refuses(trip, () => add(ana, trip, "Lunch", 8.5, 10), "the same for the traveller");
    await refuses(trip, () => add(bob, trip, "Coffee", 5, 6), "the ferry");
    const { body } = await add(bob, trip, "Dinner", 19, 20);
    await refuses(trip, () => move(bob, trip, body.id, 8, 9), "moved over the tour");
    await accepts(trip, "Museum", () => add(bob, trip, "Museum", 9, 10), [9, 10], "beside the tour only the layover is left");
    await accepts(trip, "Coffee", () => add(bob, trip, "Coffee", 12, 13), [12, 13], "a plan that was removed is in nobody's way");
    await db.exec(`UPDATE public.trip_plan_items SET status = 'in_progress' WHERE trip_id = '${trip}' AND title = 'Tour'`);
    await refuses(trip, () => add(bob, trip, "Second museum", 8.5, 9), "a tour that is under way");
  });

  it("K6 two people on the same connection: each one's own layover counts for them, and neither for anybody else", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    await layover(cy, trip, 6, 14);
    await accepts(trip, "Museum", () => add(bob, trip, "Museum", 13, 17), [13, 17], "bob has no layover");
    await accepts(trip, "Lunch", () => add(ana, trip, "Lunch", 13, 15), [13, 15], "inside ana's, past the end of cy's");
    await refuses(trip, () => add(cy, trip, "Late lunch", 13, 15), "past the end of cy's own");
  });

  it("K7 a commitment in the way of a moved plan is still refused, by the database's own rule", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    // A guide who waits at 10:00, half an hour of preparation, a quarter of an hour of patience: from 9:30 to 10:30.
    assert.ok((await command(ana, trip, "ADD_COMMITMENT", { type: "event", required_arrival_at: at(10), starts_at: at(10.25), prep_duration: "30 minutes", lateness_tolerance: "15 minutes" })).ok);
    const { body } = await add(bob, trip, "Walk", 19, 20);
    await refuses(trip, () => move(bob, trip, body.id, 10, 11), "into it");
    await refuses(trip, () => move(bob, trip, body.id, 8, 9.5), "it ends as the preparation begins, which the database counts");
    await refuses(trip, () => move(bob, trip, body.id, 10.5, 11), "it begins as the patience ends, which it counts too");
    await accepts(trip, "Walk", () => move(bob, trip, body.id, 8, 9.25), [8, 9.25], "before it");
    await accepts(trip, "Walk", () => move(bob, trip, body.id, 10.75, 12), [10.75, 12], "after it");
    await accepts(trip, "Coffee", () => add(bob, trip, "Coffee", 10, 11), [10, 11], "a new plan is not compared with commitments by the database, so it is not here");
    // A preparation that nobody here can read in minutes is not taken for none.
    assert.ok((await command(ana, trip, "ADD_COMMITMENT", { type: "event", required_arrival_at: at(60), prep_duration: "1 month" })).ok);
    await refuses(trip, () => move(bob, trip, body.id, 14, 15), "a length that cannot be read");
  });

  it("K8 the refused command leaves no receipt, and a retry of the accepted one makes no second plan", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const [refusedKey, key, moveKey] = [randomUUID(), randomUUID(), randomUUID()];
    await refuses(trip, () => add(ana, trip, "Late lunch", 15, 17, {}, { "idempotency-key": refusedKey }), "past the end");
    assert.equal(await receipts(trip, refusedKey), 0, "so the key is still free");

    const first = await accepts(trip, "Museum", () => add(bob, trip, "Museum", 9, 11, {}, { "idempotency-key": key }), [9, 11], "during ana's layover");
    const after = await held(trip);
    assert.equal(await receipts(trip, key), 1);
    const again = await add(bob, trip, "Museum", 9, 11, {}, { "idempotency-key": key });
    assert.deepEqual([again.status, again.body.id], [201, first.body.id], again.raw);
    assert.doesNotMatch(again.raw, /overrid|conflict/i);
    assert.deepEqual(await held(trip), after, "one plan, one event, the same version");

    await accepts(trip, "Museum", () => move(bob, trip, first.body.id, 12, 13, { "idempotency-key": moveKey }), [12, 13], "moved");
    const moved = await held(trip);
    assert.equal((await move(bob, trip, first.body.id, 12, 13, { "idempotency-key": moveKey })).status, 200);
    assert.deepEqual(await held(trip), moved, "moved once");
  });

  it("K9 what the command gives back says nothing of an override that nobody asked for, the retry included", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 6, 16);
    const key = randomUUID();
    const plan = { title: "Museum", starts_at: at(9), ends_at: at(11), day_date: day };
    for (const what of ["the first answer", "the retry"]) {
      const r = await command(bob, trip, "ADD_PLAN", plan, { idempotencyKey: key });
      assert.ok(r.ok, JSON.stringify(r));
      assert.equal(r.duplicate, what === "the retry");
      assert.equal("temporal_conflict" in r.result, false, what);
      assert.deepEqual([r.result.title, r.result.creator_id], ["Museum", bob.id], what);
    }
    const [event] = await db.query<any>(`SELECT payload_json FROM public.trip_events WHERE trip_id = '${trip}' ORDER BY sequence DESC LIMIT 1`);
    assert.deepEqual(event.payload_json.result.temporal_conflict, { plan_id: row.id, overridden: true, reason: "TRIP_TEMPORAL_CONFLICT" }, "the record of the trip keeps the database's note");
    const asked = await command(bob, trip, "ADD_PLAN", { ...plan, title: "Asked", override_conflicts: true });
    assert.ok(asked.ok && asked.result.temporal_conflict.overridden === true, "who asks for the override is told what it overrode");
  });

  it("K10 a plan that somebody confirms in the same moment is not overridden in silence", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    const counted = rejected();
    const { result, sent } = await whileLookedAt((time) => (time === 1 ? put(cy, trip, "Tour", 10, 12) : Promise.resolve()), () => add(bob, trip, "Museum", 9, 11));
    assert.ok(result.status >= 400, result.raw);
    assert.equal(sent, 2, "sent again once, refused for the version, and not a third time: the tour is in the way");
    assert.deepEqual((await plans(trip)).map((p) => p.title).sort(), ["Layover in Singapore (SIN)", "Tour"], "the tour is there and the museum is not");
    assert.deepEqual(rejected(), { conflict: counted.conflict + 1, version: counted.version }, "one refusal, and he is told of the overlap, not of a version he never named");
  });

  it("K11 a change elsewhere in the trip does not cost the plan; a trip that never stops changing does", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    const one = await whileLookedAt((time) => (time === 1 ? put(cy, trip, "Dinner", 19, 20) : Promise.resolve()), () => add(bob, trip, "Museum", 9, 11));
    assert.equal(one.result.status, 201, one.result.raw);
    assert.equal(one.sent, 3);
    assert.deepEqual((await named(trip, "Museum")).map(hours), [[9, 11]]);

    const counted = rejected();
    const never = await whileLookedAt((time) => put(cy, trip, `Dinner ${time}`, 19, 20), () => add(bob, trip, "Second museum", 9, 11));
    assert.ok(never.result.status >= 400, never.result.raw);
    assert.equal(never.sent, 4, "three looks, then the refusal stands");
    assert.deepEqual(await named(trip, "Second museum"), []);
    assert.deepEqual(rejected(), { conflict: counted.conflict + 1, version: counted.version });
  });

  it("K12 a caller that names the version of the trip keeps it, and is told when the trip has moved on", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    const seen = await version(trip);
    await accepts(trip, "Museum", () => add(bob, trip, "Museum", 9, 11, {}, { "if-match": String(seen) }), [9, 11], "the version it named");
    const now = await version(trip);
    assert.equal(now, seen + 1);
    const { result, sent } = await whileLookedAt(() => put(cy, trip, "Dinner", 19, 20), () => add(bob, trip, "Gallery", 12, 13, {}, { "if-match": String(now) }));
    assert.deepEqual([result.status, result.body.reason, result.body.expectedVersion, result.body.currentVersion], [409, "TRIP_VERSION_CONFLICT", now, now + 1], result.raw);
    assert.equal(sent, 2);
    assert.deepEqual(await named(trip, "Gallery"), []);
  });

  it("K13 when something cannot be read, the refusal is given back as it was", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const walk = (await add(bob, trip, "Walk", 19, 20)).body.id;
    const mine = (await add(ana, trip, "Own walk", 19, 20)).body.id;
    const unread = (test: (target: string, select: string) => boolean) => (r: { method: string; target: string; params: URLSearchParams }) =>
      r.method === "GET" && test(r.target, r.params.get("select") ?? "") ? { status: 500, body: { code: "XX000", message: "unreadable" } } : null;
    const cases: Array<[string, () => Promise<TripKernelResult>, (target: string, select: string) => boolean]> = [
      ["the version of the trip", () => command(bob, trip, "ADD_PLAN", { title: "Museum", starts_at: at(9), ends_at: at(11) }), (t, s) => t === "trips" && s === "version"],
      ["the plans in the way", () => command(bob, trip, "ADD_PLAN", { title: "Museum", starts_at: at(9), ends_at: at(11) }), (t) => t === "trip_plan_items"],
      ["the plan that is moved", () => command(bob, trip, "MOVE_PLAN", { item_id: walk, patch: { starts_at: at(9), ends_at: at(11) } }), (t, s) => t === "trip_plan_items" && !s.includes("status")],
      ["the commitments", () => command(bob, trip, "MOVE_PLAN", { item_id: walk, patch: { starts_at: at(9), ends_at: at(11) } }), (t) => t === "trip_commitments"],
      ["the zones of the trip, for the traveller's own layover", () => command(ana, trip, "MOVE_PLAN", { item_id: mine, patch: { starts_at: at(9), ends_at: at(11) } }), (t) => t === "trip_stages"],
    ];
    const before = await held(trip);
    for (const [what, work, test] of cases) {
      const fault = unread(test);
      db.bridge.faults.push(fault);
      try {
        const r = await work();
        assert.ok(!r.ok && r.reason === "TRIP_TEMPORAL_CONFLICT" && /override_conflicts/.test(r.detail ?? ""), `${what}: ${JSON.stringify(r)}`);
      } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(fault), 1); }
      assert.deepEqual(await held(trip), before, what);
      const again = await work();
      assert.ok(again.ok, `${what}, read again: ${JSON.stringify(again)}`);
      await db.exec(`UPDATE public.trip_plan_items SET removed_at = now() WHERE trip_id = '${trip}' AND title = 'Museum'; UPDATE public.trip_plan_items SET starts_at = '${at(19)}', ends_at = '${at(20)}' WHERE id IN ('${walk}', '${mine}')`);
      Object.assign(before, await held(trip));
    }
  });

  it("K14 when the second answer is lost, nobody is told that nothing was written, and the retry finds the plan", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const rpc = db.client.rpc; let calls = 0;
    const [plan, over] = [{ title: "Museum", starts_at: at(9), ends_at: at(11), day_date: day }, { idempotencyKey: randomUUID() }];
    db.client.rpc = (...args: unknown[]) => (++calls === 2 ? rpc.apply(db.client, args).then(() => { throw new Error("connection lost"); }) : rpc.apply(db.client, args));
    let lost: TripKernelResult;
    try { lost = await command(bob, trip, "ADD_PLAN", plan, over); } finally { db.client.rpc = rpc; }
    assert.deepEqual([calls, lost.ok, !lost.ok && lost.reason, !lost.ok && lost.detail], [2, false, "TRIP_KERNEL_UNAVAILABLE", "connection lost"], "not the refusal: it may have been written");
    const [row] = await named(trip, "Museum");
    assert.ok(row, "and it was");
    const again = await command(bob, trip, "ADD_PLAN", plan, over);
    assert.deepEqual([again.ok, again.ok && again.duplicate, again.ok && again.result.id], [true, true, row.id]);
    assert.equal((await named(trip, "Museum")).length, 1);
  });

  it("K15 a typed hour is compared with the traveller's layover as the moment it means, not by its digits", async () => {
    const trip = await newTrip(ana, [bob], "Asia/Singapore");
    await layover(ana, trip, 6, 16); // 14:00 to midnight in Singapore
    const typed = (title: string, from: string, to: string) => app.call("POST", `/api/trips/${trip}/plan/items`, ana, { title, category: "dining", dayDate: day, startsAt: `${day}T${from}:00`, endsAt: `${day}T${to}:00` });
    const at15 = await typed("Late lunch", "15:00", "17:00");
    assert.equal(at15.status, 201, at15.raw); // the digits run past 16:00, the hours are 07:00 to 09:00 in UTC
    const at9 = await typed("Morning", "09:00", "11:00");
    assert.equal(at9.status, 201, at9.raw); // the digits lie inside, the hours are over before the plane lands
    const counted = rejected().conflict;
    const at13 = await typed("Before landing", "13:00", "15:00");
    assert.ok(at13.status >= 400, at13.raw); // the digits lie inside, but at 13:00 the plane is still in the air
    assert.equal(rejected().conflict, counted + 1);
    assert.deepEqual((await plans(trip)).map((p) => p.title).sort(), ["Late lunch", "Layover in Singapore (SIN)", "Morning"]);
  });

  it("K16 adding an event from a list that was served goes the same way, and is noted once", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const [event, list, device] = [randomUUID(), randomUUID(), randomUUID()];
    await db.exec(`INSERT INTO public.events (id, host_id, title, state, visibility, starts_at, ends_at) VALUES ('${event}', '${cy.id}', 'Night market', 'open', 'public', '${at(9)}', '${at(11)}');
      INSERT INTO public.event_menu_legacy_responses (id, viewer, device, session_id, surface, trip, city, items, issued, expires, qualified_at_issue, source_bindings) SELECT '${list}', '${bob.id}', '${device}', '${device}', 'trip_planning', NULL, 'singapore', ARRAY['${event}']::uuid[], now() - interval '1 hour', now() + interval '1 hour', true, jsonb_object_agg(item::text, binding) FROM public.event_menu_current_sources('${bob.id}', ARRAY['${event}']::uuid[]);
      INSERT INTO public.event_menu_evidence_actors (viewer, qualified) VALUES ('${bob.id}', true) ON CONFLICT (viewer) DO UPDATE SET qualified = true;
      INSERT INTO public.event_menu_legacy_actions (response, event, kind, occurred) VALUES ('${list}', '${event}', 'visible_impression', now() - interval '30 minutes')`);
    const evidence = { response: list, device, actionAt: new Date(Date.now() - 60_000).toISOString() };
    const send = (key: string) => executeTripCommand(db.client, {
      commandId: randomUUID(), tripId: trip, actorUserId: bob.id, idempotencyKey: key, type: "ADD_PLAN",
      payload: { title: "Night market", source_type: "event", source_id: event, starts_at: at(9), ends_at: at(11) },
    }, evidence);
    const [r, again] = [await send("market"), await send("market")];
    assert.ok(r.ok && again.ok, JSON.stringify([r, again]));
    assert.deepEqual([r.duplicate, again.duplicate], [false, true]);
    assert.deepEqual((await named(trip, "Night market")).map((p) => [p.id, hours(p)]), [[r.result.id, [9, 11]]]);
    assert.deepEqual(await db.query(`SELECT kind, owner_item FROM public.event_menu_legacy_actions WHERE response = '${list}' AND kind = 'trip_add'`), [{ kind: "trip_add", owner_item: r.result.id }]);
    const unserved = await executeTripCommand(db.client, { commandId: randomUUID(), tripId: trip, actorUserId: bob.id, idempotencyKey: randomUUID(), type: "ADD_PLAN", payload: { title: "Other", source_type: "event", source_id: randomUUID(), starts_at: at(9), ends_at: at(11) } }, evidence);
    assert.ok(!unserved.ok && unserved.reason === "TRIP_EVENT_LIST_STALE", "an event that was not on the list is refused as before");
  });

  it("K17 the traveller's own stop from the layover screen, and a plan without an end, are in nobody's way, as before", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 6, 16);
    const [{ source_id: session }] = await db.query<{ source_id: string }>(`SELECT source_id FROM public.trip_plan_items WHERE id = '${row.id}'`);
    const stop = await app.call("POST", `/api/airport/sessions/${session}/plan`, ana, { title: "Gardens by the Bay", tripId: trip, startsAt: at(9) });
    assert.equal(stop.status, 201, stop.raw);
    assert.deepEqual((await named(trip, "Gardens by the Bay")).map((p) => [p.id, hours(p)]), [[stop.body.planItemId, [9, null]]]);
    await accepts(trip, "Walk", () => add(bob, trip, "Walk", 9, null), [9, null], "without an end");
  });

  it("K18 with the kernel off nothing is compared, as before, and the kernel is not called", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const { body } = await add(bob, trip, "Dinner", 19, 20);
    const events = (await held(trip)).events;
    await db.setFlags({ trip_kernel_enabled: false });
    try {
      const { sent } = await whileLookedAt(() => Promise.resolve(), async () => {
        await accepts(trip, "Museum", () => add(bob, trip, "Museum", 9, 11), [9, 11], "somebody else, during the layover");
        await accepts(trip, "Late lunch", () => add(ana, trip, "Late lunch", 15, 17), [15, 17], "the traveller, past its end");
        await accepts(trip, "Dinner", () => move(bob, trip, body.id, 10, 12), [10, 12], "moved over both");
      });
      assert.equal(sent, 0);
      assert.equal((await held(trip)).events, events);
    } finally { await db.setFlags({ trip_kernel_enabled: true }); }
  });

  it("K19 whatever is in the way, the answer is the rule's: found by the database, not by the code under test", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    await layover(cy, trip, 6, 14);
    await put(bob, trip, "Tour", 8, 9);
    await put(bob, trip, "Running", 11, 11.5, "tentative");
    await put(bob, trip, "No end", 10, null);
    await put(bob, trip, "No length", 12, 12);
    await put(bob, trip, "Called off", 12, 13, "cancelled");
    await put(bob, trip, "Maybe", 13, 14, "tentative");
    await put(bob, trip, "Ferry", 17, 18);
    await db.exec(`UPDATE public.trip_plan_items SET status = 'in_progress' WHERE trip_id = '${trip}' AND title = 'Running'`);
    assert.ok((await command(ana, trip, "ADD_COMMITMENT", { type: "event", required_arrival_at: at(14.75), starts_at: at(15), prep_duration: "15 minutes" })).ok);
    const range = (from: number, to: number) => `tstzrange('${at(from)}'::timestamptz, '${at(to)}'::timestamptz, '[)')`;
    /** The rule, said in the terms of 2779 and 2795: somebody else's layover never counts, and one's own does not when it contains the plan. */
    const refusedByRule = async (who: PressedUser, itemId: string | null, from: number, to: number): Promise<boolean> => (await db.query<{ no: boolean }>(`
      SELECT EXISTS (SELECT 1 FROM public.trip_plan_items p WHERE p.trip_id = '${trip}' AND p.removed_at IS NULL AND p.status IN ('confirmed', 'in_progress') AND p.starts_at IS NOT NULL ${itemId ? `AND p.id <> '${itemId}'` : ""}
          AND tstzrange(p.starts_at, greatest(coalesce(p.ends_at, p.starts_at), p.starts_at), '[)') && ${range(from, to)}
          AND NOT (p.source_type = 'layover_session' AND (p.creator_id <> '${who.id}' OR tstzrange(p.starts_at, p.ends_at, '[)') @> ${range(from, to)})))
        ${itemId ? `OR EXISTS (SELECT 1 FROM public.trip_commitments c WHERE c.trip_id = '${trip}' AND tstzrange(c.required_arrival_at - c.prep_duration, c.starts_at, '[]') && tstzrange('${at(from)}'::timestamptz, '${at(to)}'::timestamptz, '[]'))` : ""} AS no`))[0]!.no;
    let seed = 20261224; // the same plans in every run
    const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const people = [ana, bob, cy]; const items = new Map<PressedUser, string>();
    for (const who of people) items.set(who, await put(who, trip, `Moved by ${who.handle}`, 20, 21, "tentative"));
    const answers = { accepted: 0, refused: 0 };
    for (let i = 0; i < 150; i++) {
      const who = people[random(3)]!, from = 5 + random(52) / 4, to = from + (1 + random(12)) / 4, itemId = random(2) ? items.get(who)! : null;
      const no = await refusedByRule(who, itemId, from, to);
      const r = itemId ? await command(who, trip, "MOVE_PLAN", { item_id: itemId, patch: { starts_at: at(from), ends_at: at(to) } }) : await command(who, trip, "ADD_PLAN", { title: `Plan ${i}`, starts_at: at(from), ends_at: at(to), day_date: day });
      const why = `${who === ana ? "ana" : who === bob ? "bob" : "cy"} ${itemId ? "moves" : "adds"} ${from} to ${to}: ${JSON.stringify(r)}`;
      assert.equal(r.ok, !no, why);
      const [row] = await db.query<PlanRow>(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${trip}' AND ${itemId ? `id = '${itemId}'` : `title = 'Plan ${i}'`}`);
      if (r.ok) assert.deepEqual(hours(row!), [from, to], why); else { assert.equal(r.reason, "TRIP_TEMPORAL_CONFLICT", why); if (itemId) assert.notDeepEqual(hours(row!), [from, to], why); else assert.equal(row, undefined, why); }
      answers[r.ok ? "accepted" : "refused"]++;
    }
    assert.ok(answers.accepted >= 40 && answers.refused >= 40, `both answers were tried: ${JSON.stringify(answers)}`);
  });

  it("K20 a change that names one end of a plan is compared with the other end as it is stored", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const [his, hers] = [await put(bob, trip, "Walk", 4, 5, "tentative"), await put(ana, trip, "Own walk", 14, 15, "tentative")];
    const longer = async (who: PressedUser, itemId: string, patch: Record<string, unknown>) => { const r = await command(who, trip, "UPDATE_PLAN", { item_id: itemId, patch }); return r.ok ? "accepted" : r.reason; };
    assert.equal(await longer(bob, his, { ends_at: at(7) }), "accepted", "into the layover, by its end alone");
    assert.equal(await longer(ana, hers, { ends_at: at(16.5) }), "TRIP_TEMPORAL_CONFLICT", "out of it, by its end alone");
    assert.equal(await longer(ana, hers, { starts_at: at(5.5) }), "TRIP_TEMPORAL_CONFLICT", "out of it, by its start alone");
    assert.equal(await longer(ana, hers, { starts_at: at(13), title: "Own long walk" }), "accepted", "within it");
    assert.deepEqual([(await named(trip, "Walk")).map(hours), (await named(trip, "Own long walk")).map(hours)], [[[4, 7]], [[13, 15]]]);
  });

  /** As the plan form sends it: the hours somebody typed, without a zone. */
  const type = (who: PressedUser, trip: string, title: string, category: string, from: string, to: string) =>
    app.call("POST", `/api/trips/${trip}/plan/items`, who, { title, category, dayDate: day, startsAt: `${day}T${from}:00`, endsAt: `${day}T${to}:00` });

  it("K22 an hour that nobody can place is not refused for the layover, as the timeline names no overlap for it", async () => {
    // A ride: nobody knows on whose clock it leaves and arrives. The digits of the first run past 16:00, those of the second lie before 6:00.
    const trip = await newTrip(ana, [bob], "Asia/Singapore");
    await layover(ana, trip, 6, 16); // 14:00 to midnight in Singapore
    for (const [title, category, from, to] of [["Train back to the airport", "transport", "15:30", "16:30"], ["Flight from Dubai", "transport", "05:00", "14:00"], ["Left luggage", "other", "15:30", "16:30"]] as const) {
      const r = await type(ana, trip, title, category, from, to);
      assert.equal(r.status, 201, `${title}: ${r.raw}`);
      assert.equal((await named(trip, title)).length, 1, title);
    }
    await refuses(trip, () => type(ana, trip, "Lunch", "dining", "13:00", "15:00"), "a lunch is on the clock of the trip, and at 13:00 the plane is still in the air");
    assert.deepEqual((await told(ana, trip)).conflicts.filter((c) => c.includes("layover")), []);
  });

  it("K23 the same for a lunch on a trip whose clocks read the hour differently; what was stored as an instant is one on all of them", async () => {
    const trip = await newTrip(ana, [bob], "Australia/Sydney");
    for (const [sequence, timezone, from, to] of [[1, "Europe/Paris", -48, -6], [2, "Australia/Sydney", 30, 100]] as const) {
      assert.ok((await command(ana, trip, "ADD_STAGE", { sequence, stage_type: "city", city_id: randomUUID(), timezone, starts_at: at(from), ends_at: at(to) })).ok);
    }
    await layover(ana, trip, 6, 16);
    for (const [title, from, to] of [["Lunch", "15:30", "16:30"], ["Breakfast", "05:30", "06:30"], ["Museum", "09:00", "11:00"]] as const) {
      const r = await type(ana, trip, title, "dining", from, to);
      assert.equal(r.status, 201, `${title}: ${r.raw}`);
      assert.equal((await named(trip, title)).length, 1, title);
    }
    assert.deepEqual((await told(ana, trip)).conflicts, []);
    const instant = (from: number, to: number) => command(ana, trip, "ADD_PLAN", { title: `Opportunity ${from}`, source_type: "opportunity", source_id: randomUUID(), category: "activity", day_date: day, starts_at: at(from), ends_at: at(to) });
    assert.ok((await instant(12, 13)).ok, "inside");
    const late = await instant(15, 17);
    assert.deepEqual([late.ok, !late.ok && late.reason, await named(trip, "Opportunity 15")], [false, "TRIP_TEMPORAL_CONFLICT", []], "past the end of the layover");
  });

  it("K24 the same request sent twice at once is answered with the one plan, both times", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const [key, from] = [randomUUID(), db.client.from];
    const send = () => add(bob, trip, "Museum", 9, 11, { status: "confirmed" }, { "idempotency-key": key });
    let twin: Reply | null = null;
    // The other one is accepted after this one was refused, just before anybody looks at what is in the way.
    db.client.from = (table: string) => {
      const query = from.call(db.client, table), select = query.select;
      if (table === "trips") query.select = (columns: string, ...rest: unknown[]) => {
        const read = select.call(query, columns, ...rest), eq = read.eq;
        if (columns === "version") read.eq = (...args: unknown[]) => {
          const one = eq.apply(read, args), maybeSingle = one.maybeSingle;
          one.maybeSingle = async () => { db.client.from = from; twin = await send(); return maybeSingle.call(one); };
          return one;
        };
        return read;
      };
      return query;
    };
    let late: Reply;
    try { late = await send(); } finally { db.client.from = from; }
    assert.deepEqual([twin!.status, late.status, late.body.id], [201, 201, twin!.body.id], late.raw);
    assert.doesNotMatch(late.raw, /overrid|conflict/i);
    assert.equal((await named(trip, "Museum")).length, 1);
    assert.equal(await receipts(trip, key), 1);
  });

  // ── T: what each person is told of the plan ────────────────────────────────

  const nameOf = (p: PlanRow) => (p.source_type === "layover_session" ? `layover of ${p.creator_id === ana.id ? "ana" : p.creator_id === cy.id ? "cy" : "somebody"}` : p.title);
  /** The conflicts by name, with everything the answer derives from them held to the same plans. */
  async function told(who: PressedUser, trip: string): Promise<{ conflicts: string[]; warned: string[]; raw: string; body: any }> {
    const names = new Map((await plans(trip)).map((p) => [p.id, nameOf(p)]));
    const r = await app.call("GET", `/api/trips/${trip}/timeline`, who);
    assert.equal(r.status, 200, r.raw);
    const involved = [...new Set<string>(r.body.conflicts.flatMap((c: any) => c.planIds))].map((id) => names.get(id)).sort();
    assert.deepEqual(r.body.atRiskPlanIds.map((id: string) => names.get(id)).sort(), involved, "at risk: the plans of the conflicts");
    assert.deepEqual(r.body.days.flatMap((d: any) => d.conflictIds).map((id: string) => names.get(id)).sort(), involved, "and marked on their days");
    const warnedIn = (items: any[]) => items.filter((i) => i.warnings.includes("time_overlap")).map((i) => names.get(i.id)!).sort();
    const warned = warnedIn([...r.body.days.flatMap((d: any) => d.items), ...r.body.undated]);
    const list = await app.call("GET", `/api/trips/${trip}/plan`, who);
    assert.equal(list.status, 200, list.raw);
    assert.deepEqual(warnedIn(list.body.items), warned, "the plan list warns of the same");
    return { conflicts: r.body.conflicts.map((c: any) => c.planIds.map((id: string) => names.get(id)).sort().join(" + ")).sort(), warned, raw: r.raw + list.raw, body: r.body };
  }

  it("T1 the traveller is told of what runs out of the layover and of stops that overlap each other, not of the stops inside", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 6, 16);
    await add(ana, trip, "Gardens", 6, 8);
    await add(ana, trip, "Lunch", 12, 13);
    assert.deepEqual((await told(ana, trip)).conflicts, []);
    const shops = (await add(ana, trip, "Shops", 12.5, 14)).body.id;
    const late = await put(ana, trip, "Late lunch", 15, 17);
    const { conflicts, warned, body } = await told(ana, trip);
    assert.deepEqual(conflicts, ["Late lunch + layover of ana", "Lunch + Shops"]);
    assert.deepEqual(warned, ["Late lunch", "Lunch", "Shops", "layover of ana"]);
    assert.deepEqual(body.conflicts.find((c: any) => c.planIds.includes(late)), { reason: "TRIP_TEMPORAL_CONFLICT", kind: "PLAN_OVERLAP", commitmentIds: [], planIds: [row.id, late], shortfallMinutes: 60, overridden: false, detail: `plan items overlap by 60 min on ${day}` }, "in the words every conflict has");
    await db.exec(`UPDATE public.trip_plan_items SET status = 'cancelled' WHERE id = '${row.id}'; UPDATE public.trip_plan_items SET removed_at = now() WHERE id = '${shops}'`);
    assert.deepEqual((await told(ana, trip)).conflicts, [], "a layover that is called off is in nobody's way");
  });

  it("T2 somebody else is told of no conflict with it, and not what it is", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 6, 16);
    await add(bob, trip, "Museum", 9, 11);
    await add(bob, trip, "Dinner", 15, 18);
    const { conflicts, warned, raw, body } = await told(bob, trip);
    assert.deepEqual([conflicts, warned], [[], []]);
    assert.doesNotMatch(raw, /layover/i);
    const slot = body.days.flatMap((d: any) => d.items).find((i: any) => i.id === row.id);
    assert.deepEqual([slot.title, slot.sourceType, slot.sourceId, slot.category, slot.locationWithheld], ["Private plan", "manual", null, "other", true], "it stays the slot it was");
    assert.deepEqual((await told(ana, trip)).conflicts, ["Dinner + layover of ana"], "his dinner is over when her plane has left: that is hers to know");
  });

  it("T3 a layover between two plans neither hides that they overlap nor makes up that it overlaps them", async () => {
    const trip = await newTrip(ana, [bob]);
    await put(bob, trip, "Tour", 9, 12);
    await layover(ana, trip, 10, 20);
    await put(bob, trip, "Museum", 11, 13);
    assert.deepEqual((await told(bob, trip)).conflicts, ["Museum + Tour"]);
    assert.deepEqual((await told(ana, trip)).conflicts, ["Museum + Tour", "Tour + layover of ana"], "the museum lies inside her layover, the tour begins before it");
  });

  it("T4 two people on the same connection: each is told by their own layover, and neither of the other's", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    const [hers, his] = [await layover(ana, trip, 6, 16), await layover(cy, trip, 6, 14)];
    await add(ana, trip, "Lunch", 13, 15);
    const [a, c, b] = [await told(ana, trip), await told(cy, trip), await told(bob, trip)];
    assert.deepEqual([a.conflicts, c.conflicts, b.conflicts], [[], ["Lunch + layover of cy"], []]);
    assert.deepEqual([a.warned, c.warned, b.warned], [[], ["Lunch", "layover of cy"], []]);
    for (const [reader, other] of [[a, his], [c, hers]] as const) {
      const slot = reader.body.days.flatMap((d: any) => d.items).find((i: any) => i.id === other.id);
      assert.deepEqual([slot.title, slot.sourceType, slot.sourceId, slot.category], ["Private plan", "manual", null, "other"]);
    }
    assert.doesNotMatch(b.raw, /layover/i);
  });

  it("T5 a layover through the night counts for the next morning", async () => {
    const trip = await newTrip(ana, [bob]);
    const row = await layover(ana, trip, 14, 26); // from 22:00 in Singapore to 10:00 the next morning
    const next = at(24).slice(0, 10), dayOf = async (id: string) => (await db.query<{ on: string }>(`SELECT day_date::text AS on FROM public.trip_plan_items WHERE id = '${id}'`))[0]!.on;
    await put(ana, trip, "Sunrise", 24.25, 24.75);
    const breakfast = await put(ana, trip, "Breakfast", 25, 28);
    await db.exec(`UPDATE public.trip_plan_items SET day_date = '${next}' WHERE trip_id = '${trip}' AND title IN ('Sunrise', 'Breakfast')`);
    assert.deepEqual([await dayOf(row.id), await dayOf(breakfast)], [day, next], "the two stand on different days");
    const { conflicts, warned, body } = await told(ana, trip);
    assert.deepEqual(conflicts, ["Breakfast + layover of ana"]);
    assert.deepEqual(warned, ["Breakfast", "layover of ana"], "and the marks on the items say the same");
    assert.deepEqual(body.conflicts.map((c: any) => [c.planIds, c.detail]), [[[row.id, breakfast], `plan items overlap by 60 min on ${next}`]]);
    const his = await told(bob, trip);
    assert.deepEqual([his.conflicts, his.warned], [[], []]);
  });

  it("T6 a typed hour is compared as the moment it means", async () => {
    const trip = await newTrip(ana, [bob], "Asia/Singapore");
    await layover(ana, trip, 6, 16); // 14:00 to midnight in Singapore
    await put(ana, trip, "Dinner", 19, 21);         // typed as 19:00: 11:00 in UTC, inside. The digits are past the end.
    await put(ana, trip, "Before landing", 13, 15); // typed as 13:00: 5:00 in UTC, before it. The digits are inside.
    assert.deepEqual((await told(ana, trip)).conflicts, ["Before landing + layover of ana"]);
    assert.deepEqual((await told(bob, trip)).conflicts, []);
  });

  // ── P: a change that is not made yet ───────────────────────────────────────

  const preview = async (who: PressedUser, trip: string, change: Record<string, unknown>) => {
    const r = await app.call("POST", `/api/trips/${trip}/proposals/preview`, who, { change });
    assert.equal(r.status, 200, r.raw);
    const sim = await app.call("POST", `/api/trips/${trip}/simulate`, who, { change });
    assert.equal(sim.status, 200, sim.raw);
    const names = new Map((await plans(trip)).map((p) => [p.id, nameOf(p)]));
    return { conflicts: r.body.preview.commitmentConflicts.map((c: any) => c.planIds.map((id: string) => names.get(id) ?? id).sort().join(" + ")).sort(), feasibility: sim.body.simulation.feasibility, preview: r.body.preview, raw: r.raw + sim.raw };
  };

  it("P1 the impact preview and the simulation follow the same rule for whoever asks", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 6, 16);
    const change = (from: number, to: number) => ({ kind: "add_plan", title: "New", startsAt: at(from), endsAt: at(to) });
    const [his, inside, late] = [await preview(bob, trip, change(15, 17)), await preview(ana, trip, change(9, 11)), await preview(ana, trip, change(15, 17))];
    assert.deepEqual([his.conflicts, his.feasibility, /layover/i.test(his.raw)], [[], "FEASIBLE", false]);
    assert.deepEqual([inside.conflicts, inside.feasibility], [[], "FEASIBLE"]);
    assert.deepEqual([late.conflicts, late.feasibility], [["layover of ana + proposed"], "INFEASIBLE"]);
    await put(bob, trip, "Tour", 5, 10);
    assert.deepEqual((await preview(bob, trip, change(9, 11))).conflicts, ["Tour + proposed"], "an ordinary plan still conflicts, with the layover beginning between the two");
  });

  it("P2 a layover concerns its traveller alone, also when its row was written before it said so", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    const row = await layover(ana, trip, 6, 16);
    for (const scope of ["solo", "all_crew"]) {
      await db.exec(`UPDATE public.trip_plan_items SET plan_scope = '${scope}' WHERE id = '${row.id}'`);
      for (const who of [ana, bob]) {
        const loaded = await loadImpactState(db.client, trip, { viewerId: who.id });
        assert.ok(loaded.ok, JSON.stringify(loaded));
        const plan = loaded.state.plans.find((p) => p.id === row.id)!;
        assert.deepEqual([plan.takesTimeOf, plan.layover], [[ana.id], who === ana], scope);
        assert.deepEqual([[...plan.participantIds].sort(), plan.planScope], who === ana ? [[ana.id], "solo"] : [[ana.id, bob.id, cy.id].sort(), "all_crew"], `${scope}: what ${who.handle} is told`);
      }
      const moved = await preview(ana, trip, { kind: "move_plan", targetId: row.id, startsAt: at(7), endsAt: at(17) });
      assert.deepEqual([moved.preview.affectedParticipants, moved.preview.governance.sharedMutation], [[ana.id], false], scope);
    }
    await db.exec(`UPDATE public.trip_plan_items SET location_is_private = false WHERE id = '${row.id}'`);
    const shown = await loadImpactState(db.client, trip, { viewerId: bob.id });
    assert.deepEqual(shown.ok && shown.state.plans.map((p) => [p.participantIds, p.planScope]), [[[ana.id], "solo"]], "once she lets everybody see it, he is told whose it is");
  });

  it("P3 whoever may not see a layover is told of it word for word what they are told of any private plan", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    const row = await layover(ana, trip, 6, 16);
    const { body: { id: hotel } } = await add(ana, trip, "Hotel", 20, 22, { locationIsPrivate: true, status: "confirmed" });
    /** Every answer about one plan, without what the reader sees in the plan anyway: its id and its hours. */
    const about = async (who: PressedUser, id: string, [from, to]: number[]) => {
      const cancel = { change: { kind: "cancel_plan", targetId: id } };
      const answers = [
        await app.call("POST", `/api/trips/${trip}/proposals/preview`, who, cancel), await app.call("POST", `/api/trips/${trip}/simulate`, who, cancel),
        await app.call("POST", `/api/trips/${trip}/meeting-point`, who, { planId: id }),
      ];
      const { body } = await app.call("POST", `/api/trips/${trip}/replan`, who, { day, dropPlanIds: [id] });
      return [...answers.map((r) => [r.status, r.raw]), JSON.stringify(body.diff.entries.find((e: any) => e.planId === id))]
        .map((a) => String(a).replaceAll(id, "it").replaceAll(at(from!), "start").replaceAll(at(to!), "end"));
    };
    for (const scope of ["solo", "all_crew"]) {
      await db.exec(`UPDATE public.trip_plan_items SET plan_scope = '${scope}' WHERE id = '${row.id}'`);
      const [ofLayover, ofHotel] = [await about(bob, row.id, [6, 16]), await about(bob, hotel, [20, 22])];
      assert.deepEqual(ofLayover, ofHotel, scope);
      assert.match(ofLayover[0]!, /Private plan.*3 participant/);
      assert.doesNotMatch(ofLayover.join(), /layover|solo/i);
    }
    assert.notDeepEqual((await about(ana, row.id, [6, 16]))[0], (await about(ana, hotel, [20, 22]))[0], "she is told that it is hers alone");
  });

  it("P4 two layovers of one person that overlap are no conflict of a change on another day", async () => {
    const trip = await newTrip(ana, [bob]);
    await layover(ana, trip, 54, 64);
    await layover(ana, trip, 54.5, 64.5);
    const museum = { kind: "add_plan", title: "Museum", startsAt: at(9), endsAt: at(11) };
    const alone = await preview(ana, trip, museum);
    assert.deepEqual([alone.conflicts, alone.feasibility], [[], "FEASIBLE"], "nothing at all is planned that day");
    const there = await preview(ana, trip, { ...museum, startsAt: at(63), endsAt: at(66) });
    assert.equal(there.feasibility, "INFEASIBLE");
    assert.ok(there.conflicts.includes("layover of ana + proposed"), JSON.stringify(there.conflicts));
  });

  // ── C: the plan that Compass compares ──────────────────────────────────────

  it("C1 Compass finds a conflict only with the reader's own layover, and only for what runs out of it", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    await layover(cy, trip, 6, 14);
    await add(bob, trip, "Museum", 9, 11);
    await put(ana, trip, "Late lunch", 15, 17);
    const seen = async (who: PressedUser) => {
      const names = new Map((await plans(trip)).map((p) => [p.id, nameOf(p)]));
      const read = await fetchPlanItems(db.client, trip, who.id);
      assert.ok(read.status === "ok", JSON.stringify(read));
      const day1 = await buildTripCompassDayPlanProjection(db.client, trip, who.id, day);
      assert.ok(day1.ok);
      assert.deepEqual(day1.projection.items.map((i) => i.id).sort(), read.items.map((i) => i.id).sort(), "the plan of the day holds the same");
      return { items: read.items.map((i) => names.get(i.id)).sort(), conflicts: detectTimingConflicts(read.items).map((i) => i.itemIds.map((id) => names.get(id)).sort().join(" + ")).sort() };
    };
    assert.deepEqual(await seen(bob), { items: ["Late lunch", "Museum"], conflicts: [] });
    assert.deepEqual(await seen(ana), { items: ["Late lunch", "Museum", "layover of ana"], conflicts: ["Late lunch + layover of ana"] });
    assert.deepEqual(await seen(cy), { items: ["Late lunch", "Museum", "layover of cy"], conflicts: [] });
  });

  it("C2 the daily brief counts nobody else's layover, and takes no free time for it", async () => {
    const trip = await newTrip(ana, [bob, cy]);
    await layover(ana, trip, 6, 16);
    await layover(cy, trip, 6, 14);
    const brief = async (who: PressedUser) => {
      const names = new Map((await plans(trip)).map((p) => [p.id, nameOf(p)]));
      const { planItems, meetups } = await fetchBriefData(db.client, trip, who.id);
      const b = buildDailyBrief({ tripId: trip, userId: who.id, date: day, briefType: "trip_context", destination: "Singapore", tripStartDate: null, tripEndDate: null, planItems, meetups, recommendations: [], preferenceProfile: null });
      return { items: b.planPreview.map((i) => names.get(i.id)).sort(), free: b.openWindows.map((w) => `${w.startTime}-${w.endTime}`) };
    };
    assert.deepEqual(await brief(bob), { items: [], free: ["09:00-22:00"] }, "nothing is planned for him");
    assert.deepEqual(await brief(ana), { items: ["layover of ana"], free: ["16:00-22:00"] });
    assert.deepEqual(await brief(cy), { items: ["layover of cy"], free: ["14:00-22:00"] });
    await add(bob, trip, "Museum", 10, 12);
    assert.deepEqual(await brief(bob), { items: ["Museum"], free: ["12:00-22:00"] }, "ten in the morning is an hour after the day of the brief begins");
  });
});

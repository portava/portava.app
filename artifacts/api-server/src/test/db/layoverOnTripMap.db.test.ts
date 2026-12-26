/**
 * census-trips TR425, "Layover nested in journey", on the MAP of the trip, against the REAL MIGRATED SCHEMA through the
 * real supabase-js client and the real routers.
 *
 *   GET /trips/:tripId/map-projection and /map    the traveller's own layover, a point at its airport
 *   GET /trips/:tripId/plan/map                   not there: its row in the plan has no coordinates, and must not have
 *
 * Two travellers with a layover each and one without share a trip, and every one of them reads the map. EVERY CASE READS
 * THE ROWS BACK: a point is compared with what layover_sessions and airport_profiles hold, not with what was sent.
 *
 * The layer itself, with every failing read: src/test/tripLayoverMapLayer.test.ts.
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=<throwaway server> \
 *   node --import tsx/esm --test src/test/db/layoverOnTripMap.db.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { executeTripCommand } from "../../domain/trips/commands/tripKernel.js";
import { invalidateFeatureFlagCache } from "../../lib/hotPathCache.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const FLAGS_ON = { airport_mode_enabled: true, trip_flight_segments_enabled: true, layover_flight_connections_enabled: true, trip_operational_projections_enabled: true }; // the last one is on in production, and off in the default base

interface Point { id: string; kind: string; lat: number; lng: number; label: string | null; meta: Record<string, unknown> }

describe("TR425: a layover on the map of its trip", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb; let app: PressedApp;
  let ana: PressedUser, bob: PressedUser, cy: PressedUser;
  let trip: string;
  /** Now, to the minute. */
  const t0 = Math.floor(Date.now() / 60_000) * 60_000;

  before(async () => {
    db = await openPressedLayoverDb();
    await productionBaseFlags(db);
    await db.setFlags(FLAGS_ON);
    const routers = await Promise.all([import("../../routes/trips.js"), import("../../server/trips/readRoutes/tripMapProjection.js"), import("../../server/trips/readRoutes/tripProjections.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => m.default) });
  });
  // A trip to Tokyo with a dinner there, for three.
  beforeEach(async () => {
    [ana, bob, cy] = [await db.seedUser("ana"), await db.seedUser("bob"), await db.seedUser("cy")];
    trip = await newTrip("Tokyo in June", [bob, cy]);
    await command("ADD_PLAN", { title: "Dinner in Shibuya", category: "food", status: "confirmed", source_type: "manual", starts_at: iso(t0 + 30 * H), ends_at: iso(t0 + 32 * H), lat: 35.6595, lng: 139.7005, location_is_private: false });
  });
  after(async () => { await app?.close(); await db?.close(); });

  async function command(type: "CREATE_TRIP" | "ADD_PLAN", payload: Record<string, unknown>, tripId = trip): Promise<void> {
    const r = await executeTripCommand(db.client, { tripId, actorUserId: ana.id, actorRole: "user", commandId: randomUUID(), idempotencyKey: randomUUID(), type, payload });
    assert.ok(r.ok, `${type}: ${JSON.stringify(r)}`);
  }
  async function newTrip(title: string, members: PressedUser[] = []): Promise<string> {
    const id = randomUUID();
    await command("CREATE_TRIP", { title, destination_city: "Tokyo", destination_country: "JP" }, id);
    for (const m of members) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${id}', '${m.id}', 'member', 'accepted') ON CONFLICT DO NOTHING`);
    return id;
  }
  /** A layover typed by its traveller, as the app starts one. */
  async function layover(who: PressedUser, over: Record<string, unknown> = {}): Promise<string> {
    const r = await app.call("POST", "/api/airport/sessions", who, { iata: "LHR", tripId: trip, arrivalTime: iso(t0 - H), departureTime: iso(t0 + 5 * H), flightType: "international", ...over });
    assert.equal(r.status, 201, r.raw);
    return r.body.session.id;
  }
  const sessionRow = async (id: string) => (await db.query<any>(`SELECT * FROM public.layover_sessions WHERE id = '${id}'`))[0];
  /** An airport as it is stored. Its position is read as text, so that no client can have rounded or defaulted it. */
  const airportRow = async (iata: string) => (await db.query<{ id: string; city: string; lat: string; lng: string }>(`SELECT id, city, lat::text AS lat, lng::text AS lng FROM public.airport_profiles WHERE iata_code = '${iata}'`))[0];
  const planRow = async (sessionId: string) => (await db.query<any>(`SELECT *, day_date::text AS day_date FROM public.trip_plan_items WHERE source_type = 'layover_session' AND source_id = '${sessionId}'`))[0];

  async function map(who: PressedUser, tripId = trip, path = "map-projection"): Promise<{ body: any; raw: string; layovers: Point[] }> {
    const r = await app.call("GET", `/api/trips/${tripId}/${path}`, who);
    assert.equal(r.status, 200, r.raw);
    return { body: r.body, raw: r.raw, layovers: r.body.safetyPoints.status === "ok" ? r.body.safetyPoints.items.filter((p: Point) => p.kind === "layover") : [] };
  }
  /** What a reading says about the trip, without its moment and its version (a layover adds a plan row, and that is a new version for everybody). */
  const said = ({ body }: { body: any }) => { const { generatedAt: _g, sourceTripVersion: _v, ...rest } = body; return rest; };

  it("M1 each of two travellers sees their own layover, and the third sees what they would see if there were none", async () => {
    const nobodys = said(await map(cy));
    const mine = await layover(ana);
    const his = await layover(bob, { iata: "SIN", arrivalTime: iso(t0 + 2 * H), departureTime: iso(t0 + 9 * H) });

    for (const [who, id, iata, label, underWay] of [[ana, mine, "LHR", "London (LHR)", true], [bob, his, "SIN", "Singapore (SIN)", false]] as const) {
      const [row, airport, planned] = [await sessionRow(id), await airportRow(iata), await planRow(id)];
      assert.deepEqual([row.user_id, row.trip_id, row.status, row.airport_id], [who.id, trip, "active", airport!.id]);
      const { layovers, body } = await map(who);
      assert.deepEqual(layovers, [{
        id, kind: "layover", lat: Number(airport!.lat), lng: Number(airport!.lng), label,
        meta: { sessionId: id, startsAt: iso(Date.parse(row.arrival_time)), endsAt: iso(Date.parse(row.departure_time)), underWay, iata, day: planned.day_date },
      }], `${label}: the one layover, at the airport's stored position`);
      assert.notEqual(layovers[0]!.lat, 0);
      assert.match(body.safetyLogisticsReading, /^safety points and the endpoints of 0 transport segment\(s\); 1 layover\(s\) of yours at the airport$/);
      assert.deepEqual(said({ body: (await map(who, trip, "map")).body }), said({ body }), "GET /trips/:id/map answers the same");
      assert.deepEqual(body.activePlans.items.map((p: Point) => [p.label, p.lat, p.lng]), [["Dinner in Shibuya", 35.6595, 139.7005]], "the trip's own point is where it was");
    }

    const hers = await map(cy);
    assert.deepEqual(said(hers), nobodys, "word for word");
    assert.doesNotMatch(hers.raw, new RegExp(`${mine}|${his}|London|LHR|Singapore|SIN\\b`));
    assert.match(hers.body.safetyLogisticsReading, /; no live layover of yours on this trip$/);
  });

  it("M2 it reaches the map as its own point: the plan row keeps no coordinates, and no list of the trip's places leads to the airport", async () => {
    const id = await layover(ana);
    const row = await planRow(id);
    assert.deepEqual([row.trip_id, row.creator_id, row.lat, row.lng, row.location_is_private], [trip, ana.id, null, null, true]);
    const { body, layovers } = await map(ana);
    const others = Object.entries<any>(body).filter(([k, v]) => k !== "safetyPoints" && v?.status === "ok").flatMap(([k, v]) => v.items.map((p: Point) => [k, p.lat, p.lng]));
    assert.deepEqual(others, [["activePlans", 35.6595, 139.7005]], "no route stop, anchor, stage or plan stands at Heathrow");
    assert.equal(layovers.length, 1);
    for (const who of [ana, bob]) {
      const plan = await app.call("GET", `/api/trips/${trip}/plan/map`, who);
      assert.equal(plan.status, 200, plan.raw);
      assert.deepEqual(plan.body.items.map((i: any) => i.title), ["Dinner in Shibuya"]);
    }
  });

  it("M3 for as long as it lasts, and on the trip it belongs to", async () => {
    const id = await layover(ana);
    const drawn = async (tripId = trip) => (await map(ana, tripId)).layovers.map((p) => p.id);
    assert.deepEqual(await drawn(), [id]);

    await db.exec(`UPDATE public.layover_sessions SET status = 'returning' WHERE id = '${id}'`);
    assert.deepEqual(await drawn(), [id], "on the way back to the airport it is still a layover");

    // Its flight has left, and nothing has swept the row yet.
    await db.exec(`UPDATE public.layover_sessions SET status = 'active', arrival_time = '${iso(t0 - 9 * H)}', departure_time = '${iso(t0 - 60_000)}' WHERE id = '${id}'`);
    assert.deepEqual(await drawn(), []);
    assert.equal((await sessionRow(id)).status, "active", "the row still says so");

    const next = await layover(ana);
    const other = await newTrip("Another trip");
    await db.exec(`UPDATE public.layover_sessions SET trip_id = '${other}' WHERE id = '${next}'`);
    assert.deepEqual([await drawn(), await drawn(other)], [[], [next]], "it is on the map of the trip it was moved to, and not on the old one");
    await db.exec(`UPDATE public.layover_sessions SET trip_id = '${trip}' WHERE id = '${next}'`);
    assert.deepEqual([await drawn(), await drawn(other)], [[next], []]);

    const done = await app.call("DELETE", `/api/airport/sessions/${next}?outcome=completed`, ana);
    assert.equal(done.status, 200, done.raw);
    assert.equal((await sessionRow(next)).status, "completed");
    assert.deepEqual(await drawn(), []);
  });

  it("M4 the airport's position comes from its profile, else from the dataset by its code, and is never the columns' default 0,0", async () => {
    const id = await layover(ana);
    const at = async (sql: string) => { await db.exec(`UPDATE public.layover_sessions SET ${sql} WHERE id = '${id}'`); return map(ana); };

    // A session without a profile, as one was stored when no profile could be written.
    assert.equal(await airportRow("NRT"), undefined, "no profile of Narita here");
    const narita = await at("airport_id = NULL, manual_iata = 'NRT', manual_city = NULL");
    assert.deepEqual(narita.layovers.map((p) => [p.label, p.lat, p.lng]), [["Tokyo (NRT)", 35.772, 140.3929]]);
    assert.equal(await airportRow("NRT"), undefined, "reading the map writes no profile");

    // Two profiles whose position nobody entered. The dataset knows one of the airports.
    await db.exec(`INSERT INTO public.airport_profiles (iata_code, name, city, country, country_code) VALUES ('KIX', 'Kansai', 'Osaka', 'Japan', 'JP'), ('QQA', 'Nowhere Field', 'Nowhere', 'Nowhere', 'XX')`);
    for (const iata of ["KIX", "QQA"]) assert.deepEqual([Number((await airportRow(iata))!.lat), Number((await airportRow(iata))!.lng)], [0, 0], `${iata} is stored at the default`);
    const kansai = await at(`airport_id = '${(await airportRow("KIX"))!.id}', manual_iata = 'KIX'`);
    assert.deepEqual(kansai.layovers.map((p) => [p.label, p.lat, p.lng]), [["Osaka (KIX)", 34.4347, 135.244]]);
    const nowhere = await at(`airport_id = '${(await airportRow("QQA"))!.id}', manual_iata = 'QQA'`);
    assert.deepEqual(nowhere.body.safetyPoints, { status: "ok", items: [] }, "not drawn");
    assert.deepEqual(nowhere.body.layoversNotDrawn, [{ id, label: "Nowhere (QQA)", iata: "QQA", reason: "airport_has_no_known_position" }]);
    assert.match(nowhere.body.safetyLogisticsReading, /1 layover\(s\) of yours not drawn: no position is known for the airport/);
    for (const who of [bob, cy]) assert.ok(!("layoversNotDrawn" in (await map(who)).body), "and that is nobody else's to know");

    const typed = await at("airport_id = NULL, manual_iata = '%', manual_city = 'Somewhere'");
    assert.deepEqual([typed.layovers, typed.body.layoversNotDrawn], [[], [{ id, label: "Somewhere", iata: null, reason: "airport_has_no_known_position" }]], "a wildcard is no code: it finds no airport and breaks nothing");
  });

  it("M5 with airport_mode_enabled off the map is what it was before layovers came to it", async () => {
    await db.setFlag("airport_mode_enabled", false);
    let before: any;
    try { before = said(await map(ana)); } finally { await db.setFlag("airport_mode_enabled", true); }
    assert.equal(before.safetyLogisticsReading, "safety points and the endpoints of 0 transport segment(s)");
    assert.deepEqual(Object.keys(said(await map(ana))), Object.keys(before), "switched on, somebody without a layover gets the same fields");
    const id = await layover(ana);
    await db.setFlag("airport_mode_enabled", false);
    try {
      const off = await map(ana);
      assert.deepEqual(said(off), before);
      assert.doesNotMatch(off.raw, /layover/i);
    } finally { await db.setFlag("airport_mode_enabled", true); }
    assert.deepEqual((await map(ana)).layovers.map((p) => p.id), [id]);
  });

  it("M6 a table that cannot be read makes the layer unread, by name, for those it matters to; the rest of the map stays", async () => {
    await layover(ana);
    const without = async (table: string, work: () => Promise<void>) => {
      await db.exec(`ALTER TABLE public.${table} RENAME TO ${table}_away`);
      try { await work(); } finally { await db.exec(`ALTER TABLE public.${table}_away RENAME TO ${table}`); }
    };
    await without("airport_profiles", async () => {
      const { body } = await map(ana);
      assert.deepEqual(body.safetyPoints, { status: "unread", reason: "the airports of your layovers could not be read" });
      assert.equal(body.safetyLogisticsReading, "not assembled: the airports of the layover half could not be read");
      assert.equal(body.activePlans.items.length, 1);
      assert.equal((await map(cy)).body.safetyPoints.status, "ok", "who has no layover needs no airport");
    });
    await without("layover_sessions", async () => {
      for (const who of [ana, cy]) assert.deepEqual((await map(who)).body.safetyPoints, { status: "unread", reason: "your layovers on this trip could not be read" }, "nobody is told that they have none");
    });
    invalidateFeatureFlagCache(); // a switch that was read is remembered for some seconds
    await without("feature_flags", async () => {
      const { body } = await map(ana);
      assert.deepEqual(body.safetyPoints, { status: "unread", reason: "whether layovers are switched on could not be read" }, "a switch that cannot be read is not off");
      assert.deepEqual(body.layoversNotDrawn, []);
    });
    assert.equal((await map(ana)).layovers.length, 1);
  });

  it("M7 through one airport on the way out and on the way back: two points at one place, each with the day that the plan has it on", async () => {
    // The first lands at 17:30 there, on the same day in UTC. The second lands at 08:30 there, when it is still the day before in UTC.
    const midnight = Math.floor(t0 / (24 * H)) * 24 * H;
    const out = await layover(ana, { iata: "NRT", arrivalTime: iso(midnight + 32.5 * H), departureTime: iso(midnight + 38 * H) });
    const back = await layover(ana, { iata: "NRT", arrivalTime: iso(midnight + 263.5 * H), departureTime: iso(midnight + 270 * H) });
    const { layovers } = await map(ana);
    const airport = await airportRow("NRT");
    assert.deepEqual(layovers.map((p) => [p.id, p.lat, p.lng, p.label]), [out, back].map((id) => [id, Number(airport!.lat), Number(airport!.lng), "Tokyo (NRT)"]));
    const planned = [(await planRow(out)).day_date, (await planRow(back)).day_date];
    assert.deepEqual(layovers.map((p) => p.meta["day"]), planned);
    assert.deepEqual(planned, [iso(midnight + 24 * H).slice(0, 10), iso(midnight + 264 * H).slice(0, 10)], "read on the clocks of the airport");
  });

  it("M8 an address with the trip's id in capitals leads to the same map", async () => {
    const id = await layover(ana);
    const capitals = await map(ana, trip.toUpperCase());
    assert.deepEqual(capitals.layovers.map((p) => p.id), [id]);
    assert.deepEqual({ ...said(capitals), tripId: trip }, said(await map(ana)));
  });
});

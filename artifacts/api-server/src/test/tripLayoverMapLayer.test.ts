/**
 * The viewer's own layover on the trip's map (census-trips TR425, "Layover
 * nested in journey"): server/trips/readRoutes/tripLayoverMapLayer.ts, and the
 * safety / logistics layer of GET /trips/:tripId/map-projection and /map that
 * carries it.
 *
 * A layover's plan row has no coordinates, on purpose, so it was on no map. The
 * layer gives it a point at its airport. What is pinned here: whose layovers are
 * drawn, which are over, where an airport's position comes from and what happens
 * without one, that a failed read is said, and that nothing is read or changed
 * while `airport_mode_enabled` is off.
 *
 * The same against the real schema: test/db/layoverOnTripMap.db.test.ts.
 */
import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import app from "../app.js";
import { ok, unread, type Layer, type MapPoint } from "../domain/trips/projections/TripMapProjection.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { airportPosition, withOwnLayovers } from "../server/trips/readRoutes/tripLayoverMapLayer.js";

type Row = Record<string, any>;

const ANA = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const CY = "33333333-3333-4333-8333-333333333333";
const TRIP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_TRIP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const LHR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const H = 3_600_000;
const NOW = Date.parse("2027-06-02T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const heathrow = (o: Row = {}): Row => ({ id: LHR, iata_code: "LHR", city: "London", lat: 51.47, lng: -0.4543, timezone: "Europe/London", ...o });
const session = (o: Row = {}): Row => ({
  id: "50000000-0000-4000-8000-000000000001", user_id: ANA, trip_id: TRIP, status: "active", airport_id: LHR,
  manual_iata: "LHR", manual_city: "London", arrival_time: iso(NOW - H), departure_time: iso(NOW + 5 * H), ...o,
});

interface Read { table: string; columns: string; filters: string[] }

/** Tables behind the shape of the Supabase client, with a record of every read. `blind`: the filters are recorded and not applied. */
function client(tables: Record<string, Row[]>, o: { errorOn?: string[]; blind?: boolean } = {}) {
  const reads: Read[] = [];
  const users: Record<string, string> = { "ana-token": ANA, "bob-token": BOB, "cy-token": CY };
  return {
    reads,
    auth: { getUser: async (token: string) => (users[token] ? { data: { user: { id: users[token] } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from(table: string) {
      const read: Read = { table, columns: "*", filters: [] };
      reads.push(read);
      const tests: Array<(r: Row) => boolean> = [];
      const where = (text: string, test: (r: Row) => boolean) => { read.filters.push(text); if (!o.blind) tests.push(test); return chain; };
      const answer = (single: boolean) => {
        if (o.errorOn?.includes(table)) return { data: null, error: { message: `${table} unavailable` } };
        const rows = (tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
        if (single && rows.length > 1) return { data: null, error: { message: "more than one row" } };
        return { data: single ? rows[0] ?? null : rows, error: null };
      };
      const chain: any = {
        select: (c = "*") => { read.columns = c; return chain; },
        eq: (c: string, v: any) => where(`${c}=${v}`, (r) => r[c] === v),
        neq: (c: string, v: any) => where(`${c}!=${v}`, (r) => r[c] !== v),
        in: (c: string, v: any[]) => where(`${c} in ${v.join(",")}`, (r) => v.includes(r[c])),
        is: (c: string, v: any) => where(`${c} is ${v}`, (r) => (r[c] ?? null) === v),
        gt: (c: string, v: any) => where(`${c}>${v}`, (r) => r[c] > v), gte: (c: string, v: any) => where(`${c}>=${v}`, (r) => r[c] >= v),
        lt: (c: string, v: any) => where(`${c}<${v}`, (r) => r[c] < v), lte: (c: string, v: any) => where(`${c}<=${v}`, (r) => r[c] <= v),
        ilike: (c: string, v: string) => where(`${c} ilike ${v}`, (r) => new RegExp(`^${v.replace(/%/g, ".*").replace(/_/g, ".")}$`, "i").test(String(r[c]))),
        or: () => chain, not: () => chain, order: () => chain, limit: () => chain, range: () => chain,
        maybeSingle: async () => answer(true), single: async () => answer(true),
        then: (onF: any, onR: any) => Promise.resolve(answer(false)).then(onF, onR),
      };
      return chain;
    },
  };
}

const ON: Row[] = [{ flag: "airport_mode_enabled", enabled: true }];
const transport: MapPoint = { id: "seg:from", kind: "transport_endpoint", lat: 38.7, lng: -9.1, label: "Santa Apolónia" };
const BASE: { layer: Layer<MapPoint>; reading: string } = { layer: ok([transport]), reading: "safety points only" };

async function layerFor(viewerId: string, tables: Record<string, Row[]>, o: { errorOn?: string[]; blind?: boolean; now?: number; base?: typeof BASE } = {}) {
  const c = client({ feature_flags: ON, airport_profiles: [heathrow()], ...tables }, o);
  const out = await withOwnLayovers(c as any, { tripId: TRIP, viewerId }, o.base ?? BASE, o.now ?? NOW);
  const layovers = out.layer.status === "ok" ? out.layer.items.filter((p) => p.kind === "layover") : [];
  return { ...out, layovers, reads: c.reads };
}

describe("TR425: the viewer's own layover is a point at its airport", () => {
  it("with what a map needs to draw it and to open it, beside the points that were there", async () => {
    const r = await layerFor(ANA, { layover_sessions: [session()] });
    assert.deepEqual(r.layer, ok([transport, {
      id: session().id, kind: "layover", lat: 51.47, lng: -0.4543, label: "London (LHR)",
      meta: { sessionId: session().id, startsAt: iso(NOW - H), endsAt: iso(NOW + 5 * H), underWay: true, iata: "LHR", day: "2027-06-02" },
    }]));
    assert.equal(r.reading, "safety points only; 1 layover(s) of yours at the airport");
    assert.ok(!("notDrawn" in r), "nothing is left out, so nothing is said");
  });

  it("numeric columns that arrive as strings are the same place", async () => {
    const r = await layerFor(ANA, { layover_sessions: [session()], airport_profiles: [heathrow({ lat: "51.4700000", lng: "-0.4543000" })] });
    assert.deepEqual(r.layovers.map((p) => [p.lat, p.lng]), [[51.47, -0.4543]]);
  });

  it("another member's layover is not drawn, not counted and not hinted at: the answer is the one with no layover on the trip", async () => {
    const none = await layerFor(CY, { layover_sessions: [] });
    const others = await layerFor(CY, { layover_sessions: [session(), session({ id: "50000000-0000-4000-8000-000000000002", user_id: BOB })] });
    assert.deepEqual([others.layer, others.reading, others.notDrawn], [none.layer, none.reading, none.notDrawn]);
    assert.equal(none.reading, "safety points only; no live layover of yours on this trip");
    // And each of two travellers sees one: their own.
    const both = { layover_sessions: [session(), session({ id: "50000000-0000-4000-8000-000000000002", user_id: BOB })] };
    assert.deepEqual((await layerFor(ANA, both)).layovers.map((p) => p.id), ["50000000-0000-4000-8000-000000000001"]);
    assert.deepEqual((await layerFor(BOB, both)).layovers.map((p) => p.id), ["50000000-0000-4000-8000-000000000002"]);
  });

  it("whose it is, and of which trip, is asked of the row as well as of the query", async () => {
    const rows = [
      session(), session({ id: "50000000-0000-4000-8000-000000000002", user_id: BOB }),
      session({ id: "50000000-0000-4000-8000-000000000003", trip_id: OTHER_TRIP }), session({ id: "50000000-0000-4000-8000-000000000004", user_id: null }),
    ];
    const r = await layerFor(ANA, { layover_sessions: rows }, { blind: true });
    assert.deepEqual(r.layovers.map((p) => p.id), [session().id], "a query that filtered nothing still draws one");
    const asked = r.reads.find((x) => x.table === "layover_sessions")!;
    assert.ok([`user_id=${ANA}`, `trip_id=${TRIP}`].every((f) => asked.filters.includes(f)), asked.filters.join(" | "));
  });

  it("two at one airport, on the way out and on the way back, are two points; each says the day it begins on the clocks there", async () => {
    // 23:30 in London is half past midnight there in summer. In winter it is 23:30.
    const out = session({ arrival_time: "2027-06-02T23:30:00+00:00", departure_time: "2027-06-03T06:00:00+00:00" });
    const back = session({ id: "50000000-0000-4000-8000-000000000008", arrival_time: "2027-12-20T23:30:00+00:00", departure_time: "2027-12-21T06:00:00+00:00" });
    const days = async (tables: Record<string, Row[]>) => (await layerFor(ANA, tables)).layovers.map((p) => [p.id, p.lat, p.lng, p.meta?.["day"]]);
    assert.deepEqual(await days({ layover_sessions: [out, back] }), [[out.id, 51.47, -0.4543, "2027-06-03"], [back.id, 51.47, -0.4543, "2027-12-20"]]);
    // Without a profile the dataset knows the clocks as well: Tokyo is nine hours ahead.
    assert.deepEqual(await days({ layover_sessions: [{ ...back, airport_id: null, manual_iata: "NRT" }], airport_profiles: [] }), [[back.id, 35.772, 140.3929, "2027-12-21"]]);
    // Clocks that nobody entered are the plan's too: UTC. A zone that does not exist breaks nothing.
    for (const timezone of ["UTC", null, "Mars/Olympus"]) assert.deepEqual((await days({ layover_sessions: [out], airport_profiles: [heathrow({ timezone })] }))[0]![3], "2027-06-02", String(timezone));
  });

  it("a trip that is asked for in capitals is the same trip", async () => {
    // The database compares ids and not their letters. The layer asks the row once more, and it holds small ones.
    const c = client({ feature_flags: ON, airport_profiles: [heathrow()], layover_sessions: [session()] }, { blind: true });
    const { layer } = await withOwnLayovers(c as any, { tripId: TRIP.toUpperCase(), viewerId: ANA }, BASE, NOW);
    assert.deepEqual(layer.status === "ok" && layer.items.map((p) => p.kind), ["transport_endpoint", "layover"]);
  });

  it("a layover on another trip of the viewer's is not on this trip's map", async () => {
    const r = await layerFor(ANA, { layover_sessions: [session({ trip_id: OTHER_TRIP }), session({ id: "50000000-0000-4000-8000-000000000005", trip_id: null })] });
    assert.deepEqual(r.layovers, []);
  });
});

describe("TR425: only while it lasts", () => {
  it("on the way back to the airport it is still a layover; completed, cancelled and expired ones are over", async () => {
    for (const status of ["active", "returning"]) assert.equal((await layerFor(ANA, { layover_sessions: [session({ status })] })).layovers.length, 1, status);
    for (const status of ["completed", "cancelled", "expired"]) assert.equal((await layerFor(ANA, { layover_sessions: [session({ status })] })).layovers.length, 0, status);
  });

  it("a row that still says active is over when its flight has left, to the minute", async () => {
    const until = (ms: number) => ({ layover_sessions: [session({ arrival_time: iso(NOW - 6 * H), departure_time: iso(ms) })] });
    assert.equal((await layerFor(ANA, until(NOW + 60_000))).layovers.length, 1);
    assert.equal((await layerFor(ANA, until(NOW))).layovers.length, 0);
    assert.equal((await layerFor(ANA, until(NOW - H))).layovers.length, 0);
  });

  it("says whether it is under way: from the landing until the departure", async () => {
    const at = async (now: number) => (await layerFor(ANA, { layover_sessions: [session()] }, { now })).layovers.map((p) => p.meta?.["underWay"]);
    assert.deepEqual(await at(NOW - H - 1), [false], "before the landing");
    assert.deepEqual(await at(NOW - H), [true], "at the landing");
    assert.deepEqual(await at(NOW + 5 * H - 1), [true], "before the departure");
  });
});

describe("TR425: the airport's position is a known one or none", () => {
  const typed = (o: Row = {}) => ({ layover_sessions: [session({ airport_id: null, ...o })] });

  it("without a profile row the code finds the airport: in the table by its code, else in the static dataset", async () => {
    const inTable = await layerFor(ANA, typed({ manual_iata: "lhr", manual_city: null }));
    assert.deepEqual(inTable.layovers.map((p) => [p.label, p.lat, p.lng, p.meta?.["iata"]]), [["London (LHR)", 51.47, -0.4543, "LHR"]]);
    const inDataset = await layerFor(ANA, { ...typed({ manual_iata: "NRT", manual_city: null }), airport_profiles: [] });
    assert.deepEqual(inDataset.layovers.map((p) => [p.label, p.lat, p.lng, p.meta?.["iata"]]), [["Tokyo (NRT)", 35.772, 140.3929, "NRT"]]);
  });

  it("a profile whose position nobody entered holds the columns' default 0,0: that is not a place", async () => {
    const nowhere = [heathrow({ lat: 0, lng: 0 })];
    const known = await layerFor(ANA, { layover_sessions: [session()], airport_profiles: nowhere });
    assert.equal(known.layovers.length, 1, "the static dataset knows Heathrow");
    assert.ok(Math.abs(known.layovers[0]!.lat - 51.47) < 0.05 && Math.abs(known.layovers[0]!.lng + 0.46) < 0.05, JSON.stringify(known.layovers));
    const unknown = await layerFor(ANA, { layover_sessions: [session({ manual_iata: null })], airport_profiles: [heathrow({ iata_code: "QQQ", city: "Nowhere", lat: "0", lng: "0.0000000" })] });
    assert.deepEqual(unknown.layer, BASE.layer, "not drawn, and never at 0,0");
    assert.deepEqual(unknown.notDrawn, [{ id: session().id, label: "Nowhere (QQQ)", iata: "QQQ", reason: "airport_has_no_known_position" }]);
    assert.equal(unknown.reading, "safety points only; 1 layover(s) of yours not drawn: no position is known for the airport (listed in layoversNotDrawn)");
  });

  it("an airport nobody knows is listed by what is known of it, and does not stop the others", async () => {
    const r = await layerFor(ANA, { layover_sessions: [
      session(), session({ id: "50000000-0000-4000-8000-000000000006", airport_id: null, manual_iata: "QQQ", manual_city: "Unknown" }),
      session({ id: "50000000-0000-4000-8000-000000000007", airport_id: null, manual_iata: null, manual_city: null }),
    ] });
    assert.deepEqual(r.layovers.map((p) => p.label), ["London (LHR)"]);
    assert.deepEqual(r.notDrawn?.map((l) => [l.label, l.iata]), [["QQQ", "QQQ"], [null, null]]);
    assert.equal(r.reading, "safety points only; 1 layover(s) of yours at the airport; 2 layover(s) of yours not drawn: no position is known for the airport (listed in layoversNotDrawn)");
  });

  it("what was typed is only looked up when it can be a code: a wildcard matches no airport and is no failed read", async () => {
    for (const manual_iata of ["%", "___", "UNK", "EGLL", "", " "]) {
      const r = await layerFor(ANA, { ...typed({ manual_iata, manual_city: "London" }), airport_profiles: [heathrow(), heathrow({ id: "x", iata_code: "LGW" })] });
      assert.equal(r.layer.status, "ok", JSON.stringify(manual_iata));
      assert.deepEqual(r.notDrawn?.map((l) => [l.label, l.iata]), [["London", null]], JSON.stringify(manual_iata));
      assert.ok(!r.reads.some((x) => x.table === "airport_profiles"), `${JSON.stringify(manual_iata)} was looked up`);
    }
  });

  it("airportPosition: numbers and numeric strings, inside the world, and not 0,0", () => {
    assert.deepEqual(airportPosition(51.47, -0.4543), { lat: 51.47, lng: -0.4543 });
    assert.deepEqual(airportPosition("51.4700000", "-0.4543000"), { lat: 51.47, lng: -0.4543 });
    assert.deepEqual(airportPosition(0, -78.3547), { lat: 0, lng: -78.3547 }, "Quito is close to the equator: one zero is a place");
    for (const [lat, lng] of [[0, 0], ["0", "0.0000000"], [null, null], ["", ""], [" ", "1"], ["north", 1], [Number.NaN, 1], [91, 0], [1, 181], [undefined, 1]] as const) {
      assert.equal(airportPosition(lat, lng), null, JSON.stringify([lat, lng]));
    }
  });
});

describe("TR425: a read that failed is said, and is never an empty layer", () => {
  it("the sessions, the airports by id, and an airport by its code: the layer is unread, by name", async () => {
    const byId = { layover_sessions: [session()] };
    const byCode = { layover_sessions: [session({ airport_id: null })] };
    // Without a code there is no second way to the airport. "Nobody knows where it is" would then be a claim made of a failure.
    const onlyById = { layover_sessions: [session({ manual_iata: null })] };
    for (const [what, tables, errorOn, reason, reading] of [
      ["sessions", byId, "layover_sessions", "your layovers on this trip could not be read", "not assembled: the layover half could not be read"],
      ["airports by id", byId, "airport_profiles", "the airports of your layovers could not be read", "not assembled: the airports of the layover half could not be read"],
      ["airport by id, without a code", onlyById, "airport_profiles", "the airports of your layovers could not be read", "not assembled: the airports of the layover half could not be read"],
      ["airport by code", byCode, "airport_profiles", "the airports of your layovers could not be read", "not assembled: the airports of the layover half could not be read"],
    ] as const) {
      const r = await layerFor(ANA, tables, { errorOn: [errorOn] });
      assert.deepEqual(r.layer, unread(reason), what);
      assert.equal(r.reading, reading, what);
      assert.deepEqual(r.notDrawn, [], what);
    }
  });

  it("a layer that was unread already stays so, with its own reason, and no layover is read for it", async () => {
    const base = { layer: unread<MapPoint>("safe_return_sessions could not be read"), reading: "not assembled: the safety half could not be read" };
    const r = await layerFor(ANA, { layover_sessions: [session()] }, { base });
    assert.deepEqual([r.layer, r.reading, r.notDrawn], [base.layer, base.reading, []]);
    assert.deepEqual(r.reads.map((x) => x.table), ["feature_flags"]);
  });

  it("nobody's airports are read for a viewer without a layover", async () => {
    const r = await layerFor(CY, { layover_sessions: [session()] }, { errorOn: ["airport_profiles"] });
    assert.equal(r.layer.status, "ok");
    assert.ok(!r.reads.some((x) => x.table === "airport_profiles"));
  });
});

describe("TR425: airport_mode_enabled off: nothing is read and nothing changes", () => {
  it("gives back the layer and the reading it was given, and names no layover", async () => {
    for (const [what, flags] of [["off", [{ flag: "airport_mode_enabled", enabled: false }]], ["absent", []]] as const) {
      const r = await layerFor(ANA, { feature_flags: [...flags], layover_sessions: [session()] });
      assert.equal(r.layer, BASE.layer, what);
      assert.equal(r.reading, BASE.reading, what);
      assert.equal(r.notDrawn, undefined, what);
      assert.deepEqual([...new Set(r.reads.map((x) => x.table))], ["feature_flags"], what);
    }
  });

  it("a switch that cannot be read is not one that is off: whether there is a layover is not known, and that is said", async () => {
    const r = await layerFor(ANA, { layover_sessions: [session()] }, { errorOn: ["feature_flags"] });
    assert.deepEqual(r.layer, unread("whether layovers are switched on could not be read"));
    assert.equal(r.reading, "not assembled: whether layovers are switched on could not be read");
    assert.deepEqual(r.notDrawn, []);
    assert.deepEqual([...new Set(r.reads.map((x) => x.table))], ["feature_flags"], "and nothing else is read");
  });
});

// ── the endpoints ────────────────────────────────────────────────────────────

let server: Server | undefined; let port = 0;
beforeEach(async () => {
  if (server) return;
  await new Promise<void>((r) => { server = createServer(app); server.listen(0, "127.0.0.1", () => { server!.unref(); port = (server!.address() as any).port; r(); }); });
});
after(() => { server?.close(); _setTestClient(null as any, false); _setTestServiceClient(null as any); });

const member = (user_id: string, role = "member"): Row => ({ trip_id: TRIP, user_id, role, status: "accepted" });
const tripTables = (o: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  trips: [{ id: TRIP, owner_id: ANA, version: 7 }], trip_members: [member(ANA, "owner"), member(BOB), member(CY)],
  trip_stages: [{ id: "s1", trip_id: TRIP, stage_type: "city", state: "planned", sequence: 1, place_id: "tokyo", city_id: null }],
  places: [{ id: "tokyo", latitude: 35.68, longitude: 139.76 }],
  // The layover's row in the plan, as it is written: without coordinates, private, the traveller's.
  trip_plan_items: [{ id: "row1", trip_id: TRIP, creator_id: ANA, title: "Layover in London (LHR)", category: "layover", status: "confirmed", source_type: "layover_session", source_id: session().id,
    lat: null, lng: null, location_is_private: true, plan_scope: "solo", privacy_scope: null, location_name: "London Heathrow", removed_at: null }],
  trip_commitments: [], trip_saved_places: [], route_plans: [], route_stops: [], safe_return_sessions: [], trip_transport_segments: [],
  feature_flags: ON, airport_profiles: [heathrow()], layover_sessions: [], ...o,
});
/** The answer without the one thing that differs between two readings: the moment. */
async function map(token: string, tables: Record<string, Row[]>, o: { errorOn?: string[]; path?: string } = {}) {
  const c = client(tripTables(tables), o);
  _setTestClient(c as any, true);
  _setTestServiceClient(c as any);
  const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP}/${o.path ?? "map-projection"}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(body));
  delete body.generatedAt;
  return { body, raw: JSON.stringify(body), reads: c.reads };
}
/** Live at the real clock, which the route reads. */
const running = (o: Row = {}): Row => session({ arrival_time: iso(Date.now() - H), departure_time: iso(Date.now() + 5 * H), ...o });

describe("TR425: GET /trips/:tripId/map-projection and /map", () => {
  it("the traveller gets the point in the safety / logistics layer on both paths, and no other layer has anything at the airport", async () => {
    const { body } = await map("ana-token", { layover_sessions: [running()] });
    assert.deepEqual(body.safetyPoints.items.map((p: any) => [p.kind, p.label, p.lat, p.lng, p.meta.underWay]), [["layover", "London (LHR)", 51.47, -0.4543, true]]);
    assert.match(body.safetyLogisticsReading, /; 1 layover\(s\) of yours at the airport$/);
    assert.ok(!("layoversNotDrawn" in body));
    const elsewhere = Object.entries(body).filter(([k, v]: [string, any]) => k !== "safetyPoints" && v?.status === "ok").flatMap(([k, v]: [string, any]) => v.items.map((p: any) => [k, p.lat, p.lng]));
    assert.deepEqual(elsewhere, [["stage", 35.68, 139.76]], "the trip's own point is where it was, and no route, anchor or plan leads to London");
    assert.equal(body.census.totalPoints, 2);
    const alias = await map("ana-token", { layover_sessions: [running({ arrival_time: body.safetyPoints.items[0].meta.startsAt, departure_time: body.safetyPoints.items[0].meta.endsAt })] }, { path: "map" });
    assert.deepEqual(alias.body, body);
  });

  it("the others on the trip get the answer they would get if nobody had a layover, byte for byte", async () => {
    const before = await map("cy-token", {});
    const after = await map("cy-token", { layover_sessions: [running(), running({ id: "50000000-0000-4000-8000-000000000002", user_id: BOB })] });
    assert.equal(after.raw, before.raw);
    assert.doesNotMatch(after.raw, /London|LHR|50000000-0000/);
  });

  it("switched off, the answer is what it was before layovers could be on a map, and none is read", async () => {
    const off = await map("ana-token", { feature_flags: [], layover_sessions: [running()] });
    assert.deepEqual(off.body.safetyPoints, { status: "ok", items: [] });
    assert.doesNotMatch(off.raw, /layover/i);
    assert.ok(!off.reads.some((r) => ["layover_sessions", "airport_profiles"].includes(r.table)));
    const on = (await map("ana-token", {})).body;
    assert.deepEqual(Object.keys(on), Object.keys(off.body), "somebody without a layover gets the fields it always had");
    assert.deepEqual({ ...on, safetyLogisticsReading: on.safetyLogisticsReading.replace("; no live layover of yours on this trip", "") }, off.body);
  });

  it("when the layovers cannot be read the layer says so, and the trip's other layers stay", async () => {
    const { body } = await map("ana-token", { layover_sessions: [running()] }, { errorOn: ["layover_sessions"] });
    assert.deepEqual(body.safetyPoints, { status: "unread", reason: "your layovers on this trip could not be read" });
    assert.equal(body.safetyLogisticsReading, "not assembled: the layover half could not be read");
    assert.deepEqual(body.layoversNotDrawn, []);
    assert.equal(body.stage.items.length, 1);
    assert.equal(body.census.unread, (await map("ana-token", {})).body.census.unread + 1);
  });

  it("a layover at an airport without a known position is listed beside the layer", async () => {
    const { body } = await map("ana-token", { layover_sessions: [running({ airport_id: null, manual_iata: "QQQ", manual_city: "Nowhere" })] });
    assert.deepEqual(body.safetyPoints, { status: "ok", items: [] });
    assert.deepEqual(body.layoversNotDrawn, [{ id: session().id, label: "Nowhere (QQQ)", iata: "QQQ", reason: "airport_has_no_known_position" }]);
  });
});

/**
 * A caution zone that an administrator draws at an airport is kept, comes back
 * under the word that was chosen, and warns the plans inside it.
 *
 * `geo_zones_zone_type_check` allows city, neighborhood, venue, custom, airport
 * and hotel. The three words of the admin form are none of these, so every save
 * was refused by the database. The fake table below refuses the same words.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import airportRouter from "../routes/airport.js";
import safeReturnRouter from "../routes/safeReturn.js";
import { GEO_ZONE_DB_TYPES, GEO_ZONE_SAFETY_RATINGS } from "../lib/geoZoneSeed.js";

const ADMIN = "aaaaaaaa-1111-4111-8111-000000000001";
const TRIP = "bbbbbbbb-2222-4222-8222-000000000002";
const ITEM = "cccccccc-3333-4333-8333-000000000003";
const AIRPORT = { lat: 38.7742, lng: -9.1342 };

type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};

function setTables(over: Record<string, Row[]> = {}) {
  tables = {
    profiles: [{ id: ADMIN, role: "admin", home_city: "Lisbon", account_status: "active" }],
    feature_flags: [{ flag: "safe_return_enabled", enabled: true }],
    user_location_state: [{ user_id: ADMIN, city: "Lisbon" }],
    trip_members: [
      { trip_id: TRIP, user_id: ADMIN, role: "owner", status: "accepted" },
      { trip_id: TRIP, user_id: "someone-else", role: "member", status: "accepted" },
    ],
    geo_zones: [],
    ...over,
  };
}

function from(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let inserted: Row | null = null;
  let refused: { code: string; message: string } | null = null;
  let max = Infinity;
  const rows = () => (tables[table] ?? []).filter((r) => tests.every((t) => t(r))).slice(0, max);
  const settle = (one: boolean) => {
    if (refused) return { data: null, error: refused };
    const found = inserted ? [inserted] : rows();
    return { data: one ? found[0] ?? null : found, error: null };
  };
  const b: any = {
    select: () => b, order: () => b, is: () => b, or: () => b, not: () => b, range: () => b,
    limit: (n: number) => { max = n; return b; },
    eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; },
    neq: (c: string, v: unknown) => { tests.push((r) => r[c] !== v); return b; },
    in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
    gte: (c: string, v: number) => { tests.push((r) => r[c] >= v); return b; },
    lte: (c: string, v: number) => { tests.push((r) => r[c] <= v); return b; },
    contains: (c: string, v: Row) => { tests.push((r) => Object.entries(v).every(([k, x]) => r[c]?.[k] === x)); return b; },
    insert: (row: Row) => {
      if (table === "geo_zones" && !(GEO_ZONE_DB_TYPES as readonly string[]).includes(row.zone_type)) {
        refused = { code: "23514", message: 'new row violates check constraint "geo_zones_zone_type_check"' };
      } else {
        inserted = { id: `zone-${(tables[table] ??= []).length + 1}`, ...row };
        tables[table].push(inserted);
      }
      return b;
    },
    maybeSingle: async () => settle(true),
    single: async () => settle(true),
    then: (ok: any, bad: any) => Promise.resolve(settle(false)).then(ok, bad),
  };
  return b;
}

let server: http.Server;
let base = "";
before(async () => {
  const client: any = {
    auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) },
    from, rpc: async () => ({ data: null, error: null }),
  };
  _setTestClient(client, true);
  _setTestServiceClient(client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/", airportRouter);
  app.use("/", safeReturnRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function call(method: string, path: string, body?: object) {
  const r = await fetch(base + path, {
    method, headers: { "content-type": "application/json", authorization: "Bearer fake.jwt.token" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json()) as any };
}
const zone = (zoneType: string, over: object = {}) => ({
  iataCode: "LIS", name: `Zone ${zoneType}`, zoneType, centerLat: AIRPORT.lat, centerLng: AIRPORT.lng, radiusMeters: 1000, ...over,
});

describe("an administrator's airport caution zone", () => {
  for (const [word, rating] of [["caution_zone", "caution"], ["no_go_zone", "avoid"], ["safety_zone", "safe"]] as const) {
    it(`'${word}' is kept and comes back as '${word}'`, async () => {
      setTables();
      const saved = await call("POST", "/admin/airport/caution-zones", zone(word));
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      const row = tables.geo_zones[0]!;
      assert.equal(row.zone_type, "custom");
      assert.equal(row.safety_rating, rating);
      assert.ok((GEO_ZONE_SAFETY_RATINGS as readonly string[]).includes(row.safety_rating));
      const list = await call("GET", "/admin/airport/caution-zones?iata=LIS");
      assert.deepEqual(list.body.zones.map((z: Row) => [z.id, z.zone_type]), [[saved.body.id, word]]);
    });
  }

  it("a zone of another kind keeps its own word in the list", async () => {
    setTables({ geo_zones: [{ id: "z", zone_type: "airport", is_system: true, metadata: null }] });
    const list = await call("GET", "/admin/airport/caution-zones");
    assert.deepEqual(list.body.zones.map((z: Row) => z.zone_type), ["airport"]);
  });
});

/** Is a plan `km` to the north (and `kmEast` to the east) of `at` warned about? */
async function warned(zones: Row[], km: number, kmEast = 0, at = AIRPORT) {
  setTables({
    geo_zones: zones,
    trip_plan_items: [{
      id: ITEM, trip_id: TRIP, creator_id: ADMIN, category: "dining", starts_at: "2026-09-06T13:00:00Z", day_date: "2026-09-06",
      plan_time: "13:00", location_name: "Somewhere", location_is_private: false, privacy_scope: "crew",
      lat: at.lat + km / 111.195, lng: at.lng + kmEast / (111.195 * Math.cos((at.lat * Math.PI) / 180)),
    }],
  });
  const r = await call("GET", `/me/safe-return/suggest/${ITEM}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cautionUnknown, false);
  return (r.body.reasons as string[]).includes("location_caution_flag");
}
const cautionRow = (over: Row = {}): Row => ({
  id: "z1", zone_type: "custom", safety_rating: "caution", is_system: true, metadata: {},
  center_lat: AIRPORT.lat, center_lng: AIRPORT.lng, radius_meters: 1000, ...over,
});

describe("Safe Return warns only inside the radius of a zone", () => {
  it("a zone that was saved by the admin form warns a plan inside it", async () => {
    setTables();
    await call("POST", "/admin/airport/caution-zones", zone("caution_zone"));
    assert.equal(await warned(tables.geo_zones!, 0.5), true);
  });

  it("a zone of 1 km does not mark a plan 8 km away in the same city", async () => {
    assert.equal(await warned([cautionRow()], 8), false);
  });

  it("a wide zone that covers the plan is found behind a small one that does not", async () => {
    const wide = cautionRow({ id: "z2", radius_meters: 20_000, center_lat: AIRPORT.lat + 0.1 });
    assert.equal(await warned([cautionRow(), wide], 8), true);
  });

  it("a wide zone covers the plan on every side, also far in the north", async () => {
    const north = { lat: 64.13, lng: -21.94 };
    const wide = cautionRow({ radius_meters: 50_000, center_lat: north.lat, center_lng: north.lng });
    assert.equal(await warned([wide], 0, 45, north), true);
    assert.equal(await warned([wide], 0, 55, north), false);
  });

  it("a zone without a radius warns as before: up to 0.45 degrees around its centre", async () => {
    for (const radius_meters of [null, undefined, 0]) {
      assert.equal(await warned([cautionRow({ radius_meters })], 40), true, String(radius_meters));
      assert.equal(await warned([cautionRow({ radius_meters })], 60), false, String(radius_meters));
      assert.equal(await warned([cautionRow({ radius_meters })], 0, 60), false, String(radius_meters));
    }
  });
});

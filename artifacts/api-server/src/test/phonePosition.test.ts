/**
 * A phone's own position, on its way through the server (lib/phonePosition) —
 * without a database. src/test/db/townListPrivacy.db.test.ts runs the same path
 * on PostgreSQL.
 *
 * All positions are in open ocean and every name is invented.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { isPhonePosition, namesNoPlace, roundToTownPrecision, roundedPointSlackMeters } from "../lib/phonePosition.js";
import { resolveCanonicalLocation, type CanonicalRow, type PlaceInput } from "../lib/canonicalLocations.js";
import { geofenceRadius } from "../lib/postSchemas.js";
import placesRouter from "../routes/places.js";

const PHONE = { lat: -41.234567, lng: -120.765432 };

function meters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h)); // the app's own sphere (useGeofenceMonitor)
}

describe("rounding to about 1 km", () => {
  it("leaves at most two decimals, and the right square kilometre", () => {
    for (const degrees of [PHONE.lat, PHONE.lng, 0, -0.004, 0.005, 179.99999, -89.98765]) {
      const rounded = roundToTownPrecision(degrees);
      assert.match(String(rounded), /^-?\d+(\.\d{1,2})?$/, String(rounded));
      assert.ok(Math.abs(rounded - degrees) <= 0.005 + 1e-9);
    }
  });

  it("the slack covers every point that rounds to the tagged one, and is 0 for a point nobody rounded", () => {
    let widest = 0;
    for (const lat of [-75.5, -41.23, -0.01, 0, 12.34, 51.5, 84.99]) {
      const tagged = { lat, lng: -120.77 };
      for (const [dLat, dLng] of [[0.004999, 0.004999], [-0.004999, 0.004999], [0.004999, -0.004999], [-0.004999, -0.004999], [0, 0.004999], [0.004999, 0]] as const) {
        const phone = { lat: lat + dLat, lng: tagged.lng + dLng };
        assert.deepEqual([roundToTownPrecision(phone.lat), roundToTownPrecision(phone.lng)], [tagged.lat, tagged.lng]);
        widest = Math.max(widest, meters(phone, tagged));
        assert.ok(meters(phone, tagged) <= roundedPointSlackMeters(tagged.lat, tagged.lng), `latitude ${lat}`);
      }
    }
    assert.ok(widest > geofenceRadius("low"), "CONTROL: without the slack the 400 m fence would leave some of them outside while they are there");
    assert.equal(roundedPointSlackMeters(PHONE.lat, PHONE.lng), 0);
    assert.equal(roundedPointSlackMeters(null, null), 0);
  });
});

describe("telling a phone's position, and a label that names no place", () => {
  it("knows the ids and the source the picker stamps on a phone's fix", () => {
    for (const place of [{ id: "reverse--41.23--120.77" }, { id: "gps--41.2346--120.7654" }, { id: "nominatim-1", source: "gps" }]) assert.equal(isPhonePosition(place), true, place.id);
    for (const place of [{ id: "nominatim-1", source: "nominatim" }, { id: "google-reverse" }, { id: "manual-gpsville" }, {}]) assert.equal(isPhonePosition(place), false);
  });

  it("knows the picker's fallback names and bare coordinates, and leaves real names alone", () => {
    for (const label of ["Current Location", "  current   location ", "Unknown", "-41.2346, -120.7654", "12,34", "", null]) assert.equal(namesNoPlace(label), true, String(label));
    for (const label of ["Current River", "Unknown Pleasures Records", "Bar 12", "7, Rue des Tests", "灯籠売店"]) assert.equal(namesNoPlace(label), false, label);
  });
});

describe("GET /places/reverse", () => {
  const realFetch = globalThis.fetch;
  let server: http.Server;
  before(async () => {
    globalThis.fetch = (async (input: any) => {
      assert.match(String(input), /^https:\/\/nominatim\.openstreetmap\.org\/reverse/, "nothing else may be called");
      return new Response(JSON.stringify({ address: { town: "Reverseton", country: "Nowhere", country_code: "xn" } }), { status: 200 });
    }) as typeof fetch;
    const app = express();
    app.use(placesRouter);
    server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  });
  after(() => { globalThis.fetch = realFetch; return new Promise<void>((resolve) => server.close(() => resolve())); });

  it("says which town the phone is in, and nothing finer than two decimals about where", async () => {
    const { port } = server.address() as { port: number };
    const raw = await (await realFetch(`http://127.0.0.1:${port}/places/reverse?lat=${PHONE.lat}&lng=${PHONE.lng}`)).text();
    assert.equal(JSON.parse(raw).place.name, "Reverseton");
    assert.deepEqual(raw.match(/\d+\.\d{3,}/g) ?? [], [], raw);
  });
});

describe("the town list", () => {
  /** One in-memory `canonical_locations`: the assertions read what is in it afterwards. */
  function registry(rows: Array<Partial<CanonicalRow>> = []) {
    const table = rows.map((row, i) => ({ id: `row-${i}`, kind: "city", provider_ids: {}, aliases: [], lat: null, lng: null, country: null, country_code: null, postal_code: null, region: null, city: null, ...row })) as unknown as CanonicalRow[];
    const db: any = {
      from(name: string) {
        assert.equal(name, "canonical_locations");
        const filters: Array<(row: any) => boolean> = [];
        let write: (() => any[]) | null = null;
        const answer = () => ({ data: write ? write() : table.filter((row) => filters.every((f) => f(row))), error: null });
        const query: any = {
          select: () => query, order: () => query, limit: () => query,
          eq: (col: string, value: unknown) => { filters.push((row) => row[col] === value); return query; },
          contains: (col: string, value: any) => { filters.push((row) => (Array.isArray(value) ? value.every((v) => row[col].includes(v)) : Object.entries(value).every(([k, v]) => row[col][k] === v))); return query; },
          update: (patch: any) => { write = () => table.filter((row) => filters.every((f) => f(row))).map((row) => Object.assign(row, patch)); return query; },
          insert: (row: any) => { write = () => { const added = { id: `row-${table.length}`, ...row }; table.push(added); return [added]; }; return query; },
          single: async () => ({ data: answer().data[0], error: null }),
          then: (ok: any, no: any) => Promise.resolve(answer()).then(ok, no),
        };
        return query;
      },
    };
    return { db, table, centres: () => table.map((row) => [row.name, row.lat, row.lng]) };
  }
  const town = (over: Partial<PlaceInput>): PlaceInput => ({ id: "manual-x", type: "city", name: "Testhaven", countryCode: "XN", ...over });

  it("keeps a town the phone found, without the phone's position", async () => {
    const { db, centres } = registry([{ name: "Centreless", normalized_name: "centreless", country_code: "XN" }]);
    await resolveCanonicalLocation(db, town({ id: "reverse--41.23--120.77", name: "Phoneton", ...PHONE }));
    await resolveCanonicalLocation(db, town({ id: "gps-1", name: "Centreless", ...PHONE, source: "gps" }));
    assert.deepEqual(centres(), [["Centreless", null, null], ["Phoneton", null, null]]);
  });

  it("knows a phone's fix also behind a provider's id, and behind a name that sounds like a venue", async () => {
    const { db, centres } = registry();
    await resolveCanonicalLocation(db, town({ id: "nominatim-9", name: "Fixton", ...PHONE, source: "gps" })); // the app puts its own fix back on top of the answer
    await resolveCanonicalLocation(db, town({ id: "gps--41.2346--120.7654", type: "place", name: "Somewhere Nice", ...PHONE }));
    assert.deepEqual(centres(), [["Fixton", null, null], ["Somewhere Nice", null, null]]);
  });

  it("takes a centre only from a provider, or from a table we curate", async () => {
    const { db, centres } = registry();
    await resolveCanonicalLocation(db, town({ id: "activity-tripton", name: "Tripton", ...PHONE }));
    await resolveCanonicalLocation(db, town({ id: "nominatim-7", name: "Providerton", ...PHONE }));
    await resolveCanonicalLocation(db, town({ id: "seed-launchton", name: "Launchton", ...PHONE }), { curatedPosition: true });
    assert.deepEqual(centres(), [["Tripton", null, null], ["Providerton", PHONE.lat, PHONE.lng], ["Launchton", PHONE.lat, PHONE.lng]]);
  });

  it("keeps a venue where the picked result says it is, whoever listed it", async () => {
    const { db, centres } = registry();
    await resolveCanonicalLocation(db, town({ id: "foursquare-7", type: "place", name: "Lantern Kiosk", ...PHONE }));
    await resolveCanonicalLocation(db, town({ id: "db/7", type: "restaurant", name: "Harbour Canteen", ...PHONE }));
    assert.deepEqual(centres(), [["Lantern Kiosk", PHONE.lat, PHONE.lng], ["Harbour Canteen", PHONE.lat, PHONE.lng]]);
  });

  it("neither lists 'Current Location' nor answers with one listed earlier", async () => {
    const { db, table, centres } = registry([{ name: "Current Location", normalized_name: "current location", kind: "place", ...PHONE }]);
    for (const name of ["Current Location", "Unknown", "-41.2346, -120.7654"]) {
      const answer = await resolveCanonicalLocation(db, town({ id: `gps-${name}`, type: "place", name }));
      assert.deepEqual(answer, { canonicalId: null, canonical: {} }, name);
    }
    assert.equal(table.length, 1);
    assert.deepEqual(centres(), [["Current Location", PHONE.lat, PHONE.lng]], "an old row is left for the clean-up, not served");
  });
});

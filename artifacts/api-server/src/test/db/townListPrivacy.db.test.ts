/**
 * A phone's position and the shared list of towns (`canonical_locations`) —
 * executed on a real PostgreSQL, through the two routes the app calls in order:
 * GET /places/reverse ("Use my current location"), then POST /locations/resolve.
 *
 * `canonical_locations` is served to everybody (GET /locations/popular does not even
 * need a sign-in), so a town's centre taken from a phone is that person's position,
 * published.
 *
 * The assertions read the TABLE and the bytes that left the server, never a
 * return value. The geocoder is a stub: any other outgoing request fails the
 * test. All names are invented and the "phone" is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { logger } from "../../lib/logger.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import placesRouter from "../../routes/places.js";
import locationsRouter from "../../routes/locations.js"; import { PRIVACY_THRESHOLD_V1 } from "../../lib/intelContracts.js";

/** Where the phone is. Nothing finer than two decimals of this may leave the server or be stored. */
const PHONE = { lat: -41.234567, lng: -120.765432 };

interface TownRow { name: string; kind: string; lat: number | null; lng: number | null; provider_ids: Record<string, string> }

describe("a phone's position never becomes the centre of a town", { skip: PRESSED_SKIP_REASON }, () => {
  const realFetch = globalThis.fetch;
  let db: PressedDb;
  let server: Server;
  let base: string;
  let traveller: PressedUser;
  /** What the geocoder says is at the phone's position. */
  let address: Record<string, string> = {};

  before(async () => {
    db = await openPressedLayoverDb();
    traveller = await db.seedUser("town-traveller");
    _setTestClient(db.client, true);
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      if (url.hostname === "nominatim.openstreetmap.org") {
        return new Response(JSON.stringify({ address, display_name: Object.values(address).join(", ") }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected outgoing request to ${url.hostname}`);
    }) as typeof fetch;
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    app.use(placesRouter);
    app.use(locationsRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(async () => {
    _resetRateLimit();
    await db.exec("DELETE FROM public.trips; DELETE FROM public.canonical_locations;");
  });

  const towns = () => db.query<TownRow>("SELECT name, kind, lat, lng, provider_ids FROM public.canonical_locations ORDER BY name");
  const seedTown = (name: string, at: { lat: number; lng: number } | null, kind = "city") =>
    db.exec(`INSERT INTO public.canonical_locations(kind, name, normalized_name, display_name, country, country_code, lat, lng)
      VALUES (${lit(kind)}, ${lit(name)}, ${lit(name.toLowerCase())}, ${lit(name)}, 'Nowhere', 'XN', ${at ? at.lat : "NULL"}, ${at ? at.lng : "NULL"})`);

  async function reverse(): Promise<{ body: any; raw: string }> {
    const res = await realFetch(`${base}/places/reverse?lat=${PHONE.lat}&lng=${PHONE.lng}`);
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    return { body: JSON.parse(raw), raw };
  }
  async function resolvePlace(place: unknown): Promise<any> {
    const res = await realFetch(`${base}/locations/resolve`, {
      method: "POST",
      headers: { authorization: `Bearer ${traveller.token}`, "content-type": "application/json" },
      body: JSON.stringify({ place }),
    });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    return JSON.parse(raw);
  }

  /** No number, and no number inside a string, finer than two decimals. */
  function assertCoarse(what: string, text: string): void {
    const fine = text.match(/-?\d+\.\d{3,}/g) ?? [];
    assert.deepEqual(fine, [], `${what} carries a position finer than about 1 km: ${text}`);
  }

  it("the reverse answer carries the town and a position rounded to about 1 km, in every field", async () => {
    address = { city: "Reverseton", country: "Nowhere", country_code: "xn" };
    const { body, raw } = await reverse();
    assert.equal(body.place.name, "Reverseton");
    assertCoarse("GET /places/reverse", raw);
    assert.ok(Math.abs(body.place.lat - PHONE.lat) <= 0.005 + 1e-9 && Math.abs(body.place.lng - PHONE.lng) <= 0.005 + 1e-9, "still the right square kilometre");
  });

  it("a town the phone finds first is listed without a centre, whatever the app sends", async () => {
    address = { city: "Newfoundton", country: "Nowhere", country_code: "xn" };
    const { body } = await reverse();
    const answer = await resolvePlace(body.place);
    assert.ok(answer.canonicalId, "the town itself is still listed and bound");
    // an app that already holds an unrounded answer, or puts its own fix back on top of a rounded one
    await resolvePlace({ ...body.place, id: `reverse-${PHONE.lat.toFixed(4)}-${PHONE.lng.toFixed(4)}`, name: "Oldappton", city: "Oldappton", postalCode: "00001", ...PHONE });
    await resolvePlace({ ...body.place, id: `gps-${PHONE.lat.toFixed(4)}-${PHONE.lng.toFixed(4)}`, name: "Gpston", city: "Gpston", ...PHONE, source: "gps" });
    assert.equal((await db.query("SELECT id FROM public.canonical_locations WHERE postal_code IS NOT NULL")).length, 0, "nor is the phone's street area the town's postal code");
    const rows = await towns();
    assert.deepEqual(rows.map((r) => [r.name, r.lat, r.lng]), [["Gpston", null, null], ["Newfoundton", null, null], ["Oldappton", null, null]]);
  });

  it("a town that has no centre yet is not given the phone's", async () => {
    await seedTown("Centreless", null);
    await resolvePlace({ id: `reverse-${PHONE.lat.toFixed(4)}-${PHONE.lng.toFixed(4)}`, type: "city", name: "Centreless", country: "Nowhere", countryCode: "XN", ...PHONE });
    assert.deepEqual((await towns()).map((r) => [r.name, r.lat, r.lng]), [["Centreless", null, null]]);
  });

  it("'Current Location' is never listed, and one listed earlier is not handed to the next person", async () => {
    const place = { id: `gps-${PHONE.lat.toFixed(4)}-${PHONE.lng.toFixed(4)}`, type: "place", name: "Current Location", displayName: `${PHONE.lat.toFixed(4)}, ${PHONE.lng.toFixed(4)}`, ...PHONE, source: "gps" };
    const first = await resolvePlace(place);
    assert.equal(first.canonicalId, null);
    assert.deepEqual(await towns(), []);
    // the picker's other names for "no town here"
    await resolvePlace({ ...place, type: "city", id: `reverse-${PHONE.lat.toFixed(4)}-${PHONE.lng.toFixed(4)}`, name: "Unknown" });
    await resolvePlace({ ...place, type: "city", name: `${PHONE.lat.toFixed(4)}, ${PHONE.lng.toFixed(4)}` });
    assert.deepEqual(await towns(), []);

    await seedTown("Current Location", PHONE, "place"); // a row from before the repair: someone else's position
    const second = await resolvePlace({ id: "gps-here", type: "place", name: "Current Location", displayName: "Here", lat: null, lng: null, source: "gps" });
    assert.equal(second.canonicalId, null);
    assert.deepEqual([second.place.lat, second.place.lng], [null, null], "the answer must not carry the first person's position");
    assertCoarse("POST /locations/resolve", JSON.stringify(second));
  });

  it("a centre stored before the repair, which nobody can vouch for, leaves the server rounded", async () => {
    await seedTown("Leakton", PHONE);
    const answer = await resolvePlace({ id: "manual-leakton", type: "city", name: "Leakton", country: "Nowhere", countryCode: "XN" });
    assert.ok(answer.place.lat != null, "the town is still placed");
    assertCoarse("POST /locations/resolve", JSON.stringify(answer));
  });

  it("CONTROL: a town picked from a search provider keeps the provider's centre", async () => {
    const centre = { lat: -12.345678, lng: -101.234567 };
    await resolvePlace({ id: "nominatim-424242", type: "city", name: "Providerton", country: "Nowhere", countryCode: "XN", ...centre });
    await seedTown("Fillmeton", null);
    await resolvePlace({ id: "nominatim-434343", type: "city", name: "Fillmeton", country: "Nowhere", countryCode: "XN", ...centre });
    assert.deepEqual((await towns()).map((r) => [r.name, r.lat, r.lng]), [["Fillmeton", centre.lat, centre.lng], ["Providerton", centre.lat, centre.lng]]);
  });

  it("the public popular-cities list neither stores nor serves the exact point of somebody's trip", async () => {
    await db.exec(`INSERT INTO public.trips(id, owner_id, title, visibility, destination_city, destination_country, destination_lat, destination_lng)
      VALUES (${lit(randomUUID())}, ${lit(traveller.id)}, 'Synthetic trip', 'public', 'Tripton', 'Nowhere', ${PHONE.lat}, ${PHONE.lng}), (${lit(randomUUID())}, ${lit(traveller.id)}, 'Synthetic trip', 'private', 'Secreton', 'Nowhere', NULL, NULL),
        (${lit(randomUUID())}, ${lit(traveller.id)}, 'Synthetic trip', 'public', 'Oldleakton', 'Nowhere', NULL, NULL), (${lit(randomUUID())}, ${lit(traveller.id)}, 'Synthetic trip', 'public', 'Lonelyton', 'Nowhere', NULL, NULL)`);
    // Enough people for the list go to the first three towns, and nobody else to the last one.
    for (let n = 1; n < PRIVACY_THRESHOLD_V1.minUniqueActors; n++) {
      const other = await db.seedUser(`town-other-${n}`);
      await db.exec(`INSERT INTO public.trips(id, owner_id, title, visibility, destination_city, destination_country) VALUES ${[["public", "Tripton"], ["private", "Secreton"], ["public", "Oldleakton"]]
        .map(([visibility, town]) => `(${lit(randomUUID())}, ${lit(other.id)}, 'Synthetic trip', ${lit(visibility!)}, ${lit(town!)}, 'Nowhere')`).join(", ")}`);
    }
    await seedTown("Oldleakton", PHONE); // its centre was stored before the repair
    const res = await realFetch(`${base}/locations/popular?limit=19`);
    const raw = await res.text();
    const { places } = JSON.parse(raw) as { places: Array<{ name: string; lat: number | null; lng: number | null }> };
    const town = places.find((p) => p.name === "Tripton");
    assert.ok(town, "the trip's town is popular here, so the answer is not vacuous"); assert.ok(!raw.includes("Secreton"), "the town of a private trip is not told");
    assert.ok(!raw.includes("Lonelyton"), "the town of one person's trip is not told");
    assertCoarse("GET /locations/popular", JSON.stringify(town));
    const old = places.find((p) => p.name === "Oldleakton");
    assert.ok(old?.lat != null);
    assertCoarse("GET /locations/popular", JSON.stringify(old));
    assert.deepEqual((await towns()).filter((r) => r.name === "Tripton").map((r) => [r.lat, r.lng]), [[null, null]]);
    assert.ok((await towns()).some((r) => r.name === "Lisbon" && r.lat === 38.716), "the curated launch cities keep their curated centres");
  });
});

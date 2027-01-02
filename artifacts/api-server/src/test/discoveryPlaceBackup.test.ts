/**
 * Places while Overpass does not answer: GET /discovery and its feed ask the
 * backup (lib/discoveryPhoton.ts, lib/discoveryCatalog.ts), and the rules that
 * hold for a place of Overpass hold for a place of the backup.
 *
 *   B1  a process that does not say it is production or beta asks Overpass only
 *   B2  production and beta serve the rows with their credit, and still name "overpass" as not read
 *   B3  kept rows are served again with the same notice, are never stored, and end after ten minutes
 *   B4  a stored page that holds rows of the backup carries the notice as well
 *   B5  counts never count the backup, and never ask it
 *   B6  the feed serves the rows and names "overpass"
 *   B7  withheld and sent-away places stay away, whichever source names them
 *   B8  the same place from either source is the same row, except for its credit
 *   B9  an empty or failing backup changes nothing
 *   B10 an answer of Overpass, an empty one too, is never replaced
 *   B11 listed hours first: only among places of the map, and only where nobody asked for another order
 *   B12 a pick keeps the place that the ranking gave it
 *   B13 a place of the copy from 19 December lists no hours and is neither open nor closed now
 *
 * Nothing here reaches the network: the stand-in below refuses every other address.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/discoveryPlaceBackup.test.ts
 */
import { it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import pino from "pino";
import discoveryRouter, { _clearTestCacheEntry, _clearTestCompassCache } from "../routes/discovery.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestClient } from "../lib/http.js";
import { invalidateServeLogFlagCache } from "../lib/discoveryServeLog.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { invalidateDiscoveryEngineModeCache } from "../lib/discoveryEngineMode.js";
import { newWorld, worldClient, communityRow, type WorldState } from "./helpers/fakeDiscoveryWorld.js";

const TOKEN = "tok-backup-viewer";
const VIEWER = "0a5f0000-0000-4000-8000-0000000000b1";
// No dated copy covers this city, so every row of the backup comes from the stand-in below.
const LAT = 25.03, LNG = 121.56;
const KEY = `taipei:food:10:at(${LAT},${LNG})`;
const PAGE = `/discovery?destination=Taipei&lat=${LAT}&lng=${LNG}&radiusKm=10&category=food`;
const FEED = `/discovery/feed?city=Taipei&lat=${LAT}&lng=${LNG}&radiusKm=10&category=food`;
const COUNTS = `/discovery/counts?destination=Taipei&lat=${LAT}&lng=${LNG}&radiusKm=10`;
const CREDIT = "© OpenStreetMap contributors via Photon";

type Node = { id: number; name: string; lat?: number; lon?: number; tags?: Record<string, string> };
let overpass: Node[] | "fails" = "fails";
let backup: Node[] | "fails" = [];
let asked: string[] = [];
const spot = (n: Node) => ({ lat: n.lat ?? LAT + 0.001 * (n.id % 10), lon: n.lon ?? LNG });

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" && url.port === port) return realFetch(input, init);
    asked.push(url.hostname);
    if (url.hostname === "overpass-api.de") {
      if (overpass === "fails") return new Response("busy", { status: 429 });
      return Response.json({ elements: overpass.map((n) => ({ type: "node", id: n.id, ...spot(n), tags: { name: n.name, amenity: "cafe", ...n.tags } })) });
    }
    if (url.hostname === "photon.komoot.io") {
      if (backup === "fails") return new Response("busy", { status: 503 });
      return Response.json({ features: backup.map((n) => ({
        geometry: { type: "Point", coordinates: [spot(n).lon, spot(n).lat] },
        properties: { osm_type: "N", osm_id: n.id, name: n.name, osm_key: "amenity", osm_value: "cafe" },
      })) });
    }
    throw new Error(`no network in tests: ${url.hostname}`);
  }) as typeof globalThis.fetch;
});

let w: WorldState;
function world(tables: Record<string, unknown[]> = {}): void {
  w = newWorld({
    users: { [TOKEN]: VIEWER },
    tables: {
      discovery_places: [], places: [], external_place_references: [], profiles: [{ id: VIEWER, account_status: "active" }],
      blocks: [], user_mutes: [], rank_events: [], intel_coverage_snapshots: [], feature_flags: [], ...tables,
    },
  });
  _setTestServiceClient(worldClient(w) as any);
  _setTestClient(worldClient(w) as any, true);
}

let server: Server, port = "", clock = 0;
const realNow = Date.now;
before(async () => {
  server = createServer(express()
    .use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); })
    .use(discoveryRouter));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = String((server.address() as any).port);
});
after(async () => {
  globalThis.fetch = realFetch;
  _setTestServiceClient(null);
  await new Promise<void>((r) => server.close(() => r()));
});

const label = process.env.PORTAVA_DEPLOYMENT_ENV;
const setLabel = (v: string | undefined) => { if (v === undefined) delete process.env.PORTAVA_DEPLOYMENT_ENV; else process.env.PORTAVA_DEPLOYMENT_ENV = v; };
beforeEach(() => {
  overpass = "fails"; backup = [{ id: 11, name: "Night Cafe" }, { id: 12, name: "Day Cafe" }]; asked = [];
  clock = 0; Date.now = () => realNow() + clock;
  setLabel("production");
  for (const city of ["taipei", "london"]) for (const at of [`at(${LAT},${LNG})`, "at(51.51,-0.13)"]) _clearTestCacheEntry(`${city}:food:10:${at}`);
  _clearTestCompassCache();
  invalidateServeLogFlagCache(); invalidateFlagsCache(); invalidateDiscoveryEngineModeCache();
  world();
});
afterEach(() => { Date.now = realNow; setLabel(label); });

async function get(path: string): Promise<any> {
  const res = await realFetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
  return res.json();
}
const names = (body: any) => body.places.map((p: any) => p.name);
const settle = () => new Promise((r) => setTimeout(r, 40));
const stored = () => w.writes.filter((x) => x.table === "discovery_cache");
function notRead(body: any) {
  assert.deepEqual(body.refusal?.failedSources, ["overpass"], JSON.stringify(body.refusal));
  assert.equal(body.refusal.code, "overpass_unavailable");
  assert.equal(body.refusal.coverage, "partial");
}

for (const where of [undefined, "", "staging"]) {
  it(`B1 deployment ${JSON.stringify(where)}: only Overpass is asked, and the answer is the one of before`, async () => {
    setLabel(where);
    const body = await get(PAGE);
    assert.deepEqual(body.places, []);
    notRead(body);
    assert.deepEqual(asked, ["overpass-api.de"]);
  });
}

for (const where of ["production", "beta"]) {
  it(`B2 ${where}: the rows are served with their credit, and "overpass" is named as not read`, async () => {
    setLabel(where);
    const body = await get(PAGE);
    assert.deepEqual(names(body).sort(), ["Day Cafe", "Night Cafe"]);
    assert.ok(body.places.every((p: any) => p.attribution === CREDIT), JSON.stringify(body.places[0]));
    notRead(body);
  });
}

it("B3 kept rows: the same notice, never stored, and Overpass is asked again after ten minutes", async () => {
  await get(PAGE);
  asked = [];
  const again = await get(PAGE);
  assert.deepEqual(asked, [], "nobody is asked again at once");
  assert.equal(again.places.length, 2);
  assert.ok(again.places.every((p: any) => p.attribution === CREDIT));
  notRead(again);
  await settle();
  assert.deepEqual(stored(), [], "a small area is not stored as the city");

  overpass = [{ id: 21, name: "Whole City" }];
  clock = 11 * 60_000;
  const later = await get(PAGE);
  assert.deepEqual(names(later), ["Whole City"]);
  assert.equal(later.refusal, undefined);
  await settle();
  assert.equal(stored().length, 1, "CONTROL: an answer of Overpass is stored");
});

it("B4 a stored page with rows of the backup carries the notice", async () => {
  const row = { id: "node/31", name: "Stored Cafe", category: "food", type: "cafe", lat: LAT, lng: LNG, tags: [], openingHours: null, isOpenNow: null, rating: null };
  const entry = (attribution?: string) => ({ discovery_cache: [{
    cache_key: KEY, places: [{ ...row, ...(attribution ? { attribution } : {}) }],
    cached_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  }] });
  world(entry(`${CREDIT} · 2026-12-19`));
  const body = await get(PAGE);
  assert.deepEqual(names(body), ["Stored Cafe"]);
  notRead(body);
  _clearTestCacheEntry(KEY);
  world(entry());
  assert.equal((await get(PAGE)).refusal, undefined, "CONTROL: a stored answer of Overpass is whole");
});

it("B5 counts: rows of the backup are not counted, and it is not asked", async () => {
  await get(PAGE); // the backup's rows are kept for food now
  asked = [];
  const body = await get(COUNTS);
  assert.deepEqual(body.counts, {});
  assert.equal(body.refusal?.code, "category_counts_failed");
  assert.deepEqual([...new Set(asked)], ["overpass-api.de"]);
  overpass = [{ id: 21, name: "Whole City" }];
  assert.equal((await get(COUNTS)).counts.food, 1, "CONTROL: an answer of Overpass is counted, although rows of the backup are still kept");
});

it("B6 the feed serves the rows and names \"overpass\"", async () => {
  const body = await get(FEED);
  assert.deepEqual(names(body).sort(), ["Day Cafe", "Night Cafe"]);
  assert.ok(body.refusal?.failedSources.includes("overpass"), JSON.stringify(body.refusal));
  assert.equal(body.refusal.coverage, "partial");
});

for (const source of ["overpass", "backup"] as const) {
  it(`B7 from ${source}: a withheld place and one that was sent away stay away`, async () => {
    const nodes = [{ id: 41, name: "Withheld" }, { id: 42, name: "Sent Away" }, { id: 43, name: "Shown" }];
    if (source === "overpass") overpass = nodes; else backup = nodes;
    const canonical = "22222222-2222-4222-8222-000000000041";
    world({
      external_place_references: [{ provider: "osm", provider_place_id: "node/41", place_id: canonical }],
      places: [{ id: canonical, moderation_status: "withheld", merged_into_place_id: null }],
      rank_events: [{ user_id: VIEWER, surface: "discovery", outcome: "dismiss", item_id: "node/42" }],
    });
    assert.deepEqual(names(await get(PAGE)), ["Shown"]);
    assert.deepEqual(names(await get(FEED)), ["Shown"]);
  });
}

it("B8 the same place from either source is the same row, except for its credit", async () => {
  backup = [{ id: 51, name: "Twin Cafe" }];
  const other = await get(PAGE);
  _clearTestCacheEntry(KEY);
  overpass = backup;
  const first = await get(PAGE);
  const bare = ({ places }: any) => places.map(({ attribution: _credit, recommendationId: _serve, provenance: _when, ...row }: any) => row);
  assert.deepEqual(bare(other), bare(first));
  assert.equal(first.places[0].attribution ?? null, null);
});

it("B9 an empty or failing backup changes nothing", async () => {
  for (const nothing of [[], "fails"] as const) {
    backup = nothing as typeof backup;
    world({ discovery_places: [communityRow("11111111-1111-4111-8111-000000000001", { city: "Taipei", lat: LAT, lng: LNG })] });
    const body = await get(PAGE);
    assert.equal(body.places.length, 1);
    notRead(body);
  }
});

it("B10 an answer of Overpass, an empty one too, is never replaced", async () => {
  overpass = [];
  const body = await get(PAGE);
  assert.deepEqual(body.places, []);
  assert.equal(body.refusal, undefined);
  assert.deepEqual(asked, ["overpass-api.de"]);
});

it("B11 places of the map with listed hours come first where nobody asked for another order", async () => {
  overpass = [
    { id: 61, name: "No Hours", lat: 51.51, lon: -0.13 },
    { id: 62, name: "Own Hours", lat: 51.515, lon: -0.13, tags: { opening_hours: "Mo-Su 08:00-20:00" } },
    // The copy of 19 December has hours for this one. The map has none today.
    { id: 5060805697, name: "McDonald's", lat: 51.5102554, lon: -0.1308179 },
  ];
  const London = "/discovery?destination=London&lat=51.51&lng=-0.13&radiusKm=10&category=food";
  const body = await get(London);
  assert.equal(names(body)[0], "Own Hours");
  assert.deepEqual(Object.fromEntries(body.places.map((p: any) => [p.name, p.openingHours])),
    { "Own Hours": "Mo-Su 08:00-20:00", "No Hours": null, "McDonald's": null }, "no hours of another day are added");
  const nearest = await get(`${London}&sortBy=nearest&userLat=51.51&userLng=-0.13`);
  assert.equal(names(nearest)[0], "No Hours", "the order somebody asked for stays");
});

// The expected places are those of the same request without the order of listed hours.
for (const [who, headers, spot] of [["signed in", { authorization: `Bearer ${TOKEN}` }, 0], ["signed out", {}, 4]] as const) {
  for (const listed of ["all", "every second one", "none"]) {
    it(`B12 ${who}, hours listed for ${listed} of the map places: a traveller's pick keeps its rank`, async () => {
      overpass = Array.from({ length: 40 }, (_, i) => ({
        id: 101 + i, name: `Cafe ${i}`, lat: LAT + 0.0005 * i, lon: LNG,
        tags: listed === "all" || (listed !== "none" && i % 2) ? { opening_hours: "Mo-Su 08:00-20:00" } : undefined,
      }));
      world({ discovery_places: [communityRow("11111111-1111-4111-8111-000000000001", { name: "Traveller Pick", city: "Taipei", lat: LAT, lng: LNG })] });
      const body = await (await realFetch(`http://127.0.0.1:${port}${PAGE}`, { headers })).json() as any;
      assert.equal(names(body).indexOf("Traveller Pick"), spot);
      assert.equal(body.total, 41);
      const hours = body.places.filter((p: any) => p.name !== "Traveller Pick").map((p: any) => !!p.openingHours);
      assert.deepEqual(hours, [...hours].sort((a, b) => Number(b) - Number(a)), "the map places with hours are first among themselves");
      assert.equal(hours[0], listed !== "none");
    });
  }
}

it("B13 a place of the copy from 19 December lists no hours and is neither open nor closed now", async () => {
  Date.now = () => Date.parse("2027-01-04T04:00:00Z"); // noon in Bali
  const Ubud = "/discovery?destination=Ubud&lat=-8.190544&lng=115.1843464&radiusKm=5&category=food", clear = () => _clearTestCacheEntry("ubud:food:5:at(-8.19,115.18)");
  clear(); overpass = [{ id: 71, name: "Open At Noon", lat: -8.19, lon: 115.18, tags: { opening_hours: "Mo-Su 08:00-20:00" } }];
  assert.equal((await get(Ubud)).places[0].isOpenNow, true, "CONTROL: hours of the map of today are read against the clock");
  clear(); overpass = backup = "fails";
  const body = await get(Ubud);
  assert.ok(body.places.length > 5 && body.places.every((p: any) => p.attribution === `${CREDIT} · 2026-12-19`), "the copy answered");
  assert.deepEqual([...new Set(body.places.flatMap((p: any) => [p.isOpenNow, p.openingHours]))], [null]);
  assert.deepEqual((await get(`${Ubud}&openNow=1`)).places, [], "nothing of it is offered as open now");
  clear();
});

it("B13 a page that an earlier release stored with hours of the copy does not claim them either", async () => {
  Date.now = () => Date.parse("2027-01-04T04:00:00Z"); // noon in Taipei
  const row = { id: "node/31", name: "Stored Cafe", category: "food", type: "cafe", lat: LAT, lng: LNG, tags: [], openingHours: "Mo-Su 08:00-20:00", isOpenNow: true, rating: null };
  const at = Date.now(), seen = async (attribution?: string) => {
    _clearTestCacheEntry(KEY);
    world({ discovery_cache: [{ cache_key: KEY, places: [{ ...row, attribution }], cached_at: new Date(at).toISOString(), expires_at: new Date(at + 3_600_000).toISOString() }] });
    return (await get(PAGE)).places.map((p: any) => [p.name, p.openingHours, p.isOpenNow]);
  };
  assert.deepEqual(await seen(), [["Stored Cafe", "Mo-Su 08:00-20:00", true]], "CONTROL: a stored answer of Overpass");
  assert.deepEqual(await seen(`${CREDIT} · 2026-12-19`), [["Stored Cafe", null, null]]);
});

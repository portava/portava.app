/**
 * census-discovery §94.10 (lane W11-X2, round 2), DV-83 — the OSM half of
 * GET /discovery and GET /discovery/feed can say it failed.
 *
 * `queryOverpass` answered `[]` for a transport failure, a non-OK status (the
 * rate limit this deployment has hit) and an unparseable body, the same `[]` a
 * city with nothing tagged gets. `sendDiscoveryPlacesEnvelope` said so in its
 * own words ("Overpass cannot [report]"). So on every cold serve path the
 * places list lost its whole OSM half to an outage and the envelope named
 * nothing: a consumer cannot branch on a failure it is never sent (§80.1's
 * reasoning for the event posts, here for the places).
 *
 *   O1  Overpass 429: `partial`, failedSources ["overpass"], code
 *       `overpass_unavailable`, class `upstream_unavailable`; the DB rows kept and logged
 *   O2  Overpass unreachable (a throw): the same
 *   O3  Overpass 200 with an unparseable body: the same
 *   O4  all three retrievals failed and nothing served: `nothing`, the combined code, no exposure
 *   O5  the feed's places half names "overpass" beside its categories' failures
 *   O6  a failed Overpass read is never cached: the next healthy request serves OSM rows
 *   O7  GET /discovery/counts: a count over the DB half alone is a different number, so
 *       every category whose Overpass read failed is a failed category (D11's own rule)
 *   C1  CONTROL: Overpass ANSWERING empty is an empty half, not a failure — no refusal
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/discoveryOverpassFailedSource.test.ts
 */
import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import pino from "pino";
import discoveryRouter, { _clearTestCacheEntry, _clearTestCompassCache, _hasTestCacheEntry } from "../routes/discovery.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestClient } from "../lib/http.js";
import { invalidateServeLogFlagCache } from "../lib/discoveryServeLog.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { invalidateDiscoveryEngineModeCache } from "../lib/discoveryEngineMode.js";
import { newWorld, worldClient, flag, communityRow, overpassBody, type WorldState } from "./helpers/fakeDiscoveryWorld.js";

type OverpassMode = "ok" | "empty" | "429" | "throws" | "badjson"; let overpassJson: ((query: string) => unknown) | null = null;  // §126: a 200 JSON body chosen per test from the decoded query (the remark cases); null = use `overpass`
let overpass: OverpassMode = "ok";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const s = String(typeof url === "string" ? url : (url as URL).href ?? "");
  if (s.includes("overpass-api.de")) {
    if (overpassJson) return new Response(JSON.stringify(overpassJson(decodeURIComponent(s))), { status: 200, headers: { "content-type": "application/json" } }); if (overpass === "throws") throw new Error("socket hang up");
    if (overpass === "429") return new Response("rate limited", { status: 429 });
    if (overpass === "badjson") return new Response("<html>gateway</html>", { status: 200 });
    if (overpass === "empty") return new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(overpassBody([{ id: 71, name: "OSM Taco", amenity: "fast_food" }])), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (s.includes("nominatim.openstreetmap.org")) throw new Error("Network blocked in test environment");
  return realFetch(url, init);
}) as typeof globalThis.fetch;

const TOKEN = "tok-osm-viewer";
const VIEWER = "0a5f0000-0000-4000-8000-000000000001";
const COLD = "/discovery?destination=Miami&lat=25.77&lng=-80.19&radiusKm=10&category=food";
const FEED = "/discovery/feed?city=Miami&lat=25.77&lng=-80.19&radiusKm=10&category=food";

function world(opts: { errorTables?: string[] } = {}): WorldState {
  const w = newWorld({
    users: { [TOKEN]: VIEWER },
    tables: {
      feature_flags: [flag("discovery_serve_log_enabled", true)],
      discovery_places: [communityRow("11111111-1111-4111-8111-000000000001")],
      places: [], profiles: [{ id: VIEWER, account_status: "active" }],
      blocks: [], user_mutes: [], rank_events: [], intel_coverage_snapshots: [],
    },
  });
  for (const t of opts.errorTables ?? []) w.errorTables.add(t);
  return w;
}

let w: WorldState;
function use(next: WorldState): void {
  w = next;
  const c = worldClient(w);
  _setTestServiceClient(c as any);
  _setTestClient(c as any, true);
}

let server: Server;
let base = "";
before(async () => {
  server = createServer(express()
    .use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); })
    .use(discoveryRouter));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  globalThis.fetch = realFetch;
  _setTestServiceClient(null);
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  overpass = "ok"; overpassJson = null;
  _clearTestCacheEntry("miami:food:10");
  _clearTestCompassCache();
  invalidateServeLogFlagCache(); invalidateFlagsCache(); invalidateDiscoveryEngineModeCache();
});

async function get(path: string): Promise<any> {
  const res = await realFetch(`${base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
  return res.json();
}
const settle = () => new Promise((r) => setTimeout(r, 60));
const impressions = () => w.writes.filter((x) => x.table === "rank_events" && Array.isArray(x.payload)).flatMap((x) => x.payload as any[]);

describe("§94.10 — Overpass failing is a named source, not a smaller city", () => {
  for (const mode of ["429", "throws", "badjson"] as const) {
    it(`O1–O3 Overpass ${mode}: partial, ["overpass"], upstream_unavailable; the DB rows kept and logged`, async () => {
      use(world());
      overpass = mode;
      const body = await get(COLD);
      assert.ok(body.places.length >= 1, `the curated row is real and kept: ${JSON.stringify(body).slice(0, 300)}`);
      assert.ok(body.refusal, `an Overpass ${mode} must be on the envelope`);
      assert.deepEqual(body.refusal.failedSources, ["overpass"]);
      assert.equal(body.refusal.code, "overpass_unavailable");
      assert.equal(body.refusal.class, "upstream_unavailable");
      assert.equal(body.refusal.coverage, "partial");
      await settle();
      assert.ok(impressions().length >= 1, "a partial serve's rows really were served and are logged");
    });
  }

  it("O4 all three retrievals failed and nothing served: coverage nothing, the combined code, no exposure", async () => {
    use(world({ errorTables: ["discovery_places", "places"] }));
    overpass = "429";
    const body = await get(COLD);
    assert.deepEqual(body.places, []);
    assert.equal(body.refusal?.coverage, "nothing", JSON.stringify(body.refusal));
    assert.equal(body.refusal?.code, "discovery_place_sources_read_failed");
    assert.deepEqual([...body.refusal.failedSources].sort(), ["discovery_places", "overpass", "places"]);
    await settle();
    assert.equal(impressions().length, 0);
  });

  it("O5 the feed's places half names overpass", async () => {
    use(world());
    overpass = "throws";
    const body = await get(FEED);
    assert.ok(body.places.length >= 1);
    assert.equal(body.refusal?.coverage, "partial");
    assert.ok(body.refusal?.failedSources.includes("overpass"), JSON.stringify(body.refusal));
    assert.equal(body.refusal?.code, "feed_places_read_failed");
  });

  it("O6 a failed Overpass read is never cached: the next healthy request serves the OSM rows", async () => {
    use(world());
    overpass = "429";
    const failed = await get(COLD);
    assert.equal(failed.refusal?.code, "overpass_unavailable");
    overpass = "ok";
    const healthy = await get(COLD);
    assert.ok(healthy.places.some((p: any) => p.name === "OSM Taco"), `served from Overpass, not a cached failure: ${healthy.places.map((p: any) => p.name)}`);
    assert.equal(healthy.refusal, undefined);
  });

  it("O7 counts: every category whose Overpass read failed is a failed category, never a smaller count", async () => {
    use(world());
    overpass = "429";
    const body = await get("/discovery/counts?destination=Miami&lat=25.77&lng=-80.19&radiusKm=10");
    assert.deepEqual(body.counts, {}, JSON.stringify(body));
    assert.equal(body.refusal?.coverage, "nothing");
    assert.equal(body.refusal?.code, "category_counts_failed");
    overpass = "empty";
    const ok = await get("/discovery/counts?destination=Lisbon&lat=38.72&lng=-9.14&radiusKm=10");
    assert.equal(ok.refusal, undefined, "CONTROL: an empty Overpass answer is counted, not refused");
  });

  it("C1 CONTROL: Overpass answering empty is an empty half, not a failure — no refusal", async () => {
    use(world());
    overpass = "empty";
    const body = await get(COLD);
    assert.ok(body.places.length >= 1);
    assert.equal(body.refusal, undefined);
    const feed = await get(FEED);
    assert.equal(feed.refusal, undefined);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// census-discovery §126 (wave W, DV-83, §98.1 finding 1; ported from PR #530 round 3) —
// Overpass reports a query it could not finish INSIDE an HTTP 200.
//
// The query sets `[timeout:20]`. When Overpass exceeds that, or its memory
// limit, it still answers 200, with `remark: "runtime error: …"` and the
// elements it had written so far: none, or a truncated set. `queryOverpass`
// never read `remark`, so a timed-out query served the smaller city with no
// refusal, wrote it to Cache A and L2 for 2 hours, and the counts answered with
// a five-minute public cache header.
//
//   X1  200, no elements, a timeout remark: `partial`, ["overpass"], upstream_unavailable; never cached (A, L2)
//   X2  200, TRUNCATED elements, an out-of-memory remark: the same; the truncated rows are not served; never cached
//   X3  the feed names "overpass" for both remark forms
//   X4  the counts refuse for both remark forms, with no public Cache-Control
//   X5  fail-closed forms: a remark in no Overpass form, a 200 JSON body with no `elements` array,
//       an informational remark followed by an error, a remark that is not a string, and a JSON null body
//   C2  CONTROL: a 200 with elements and no remark is served, cached in A and L2, and counted with the public header
//   C3  CONTROL: an informational `runtime remark:`, or an empty remark, is not a failure — served and cached
// ─────────────────────────────────────────────────────────────────────────────

const TIMEOUT_REMARK = 'runtime error: Query timed out in "query" at line 3 after 21 seconds.';
const MEMORY_REMARK = "runtime error: Query run out of memory using about 2048 MB of RAM.";
const TACO = overpassBody([{ id: 71, name: "OSM Taco", amenity: "fast_food" }]);
const REMARK_CASES = [
  { name: "empty + timeout remark", body: { elements: [], remark: TIMEOUT_REMARK } },
  { name: "truncated + out-of-memory remark", body: { ...TACO, remark: MEMORY_REMARK } },
] as const;
const l2Writes = () => w.writes.filter((x) => x.table === "discovery_cache");
async function getRaw(path: string): Promise<{ body: any; cacheControl: string | null }> {
  const res = await realFetch(`${base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
  return { body: await res.json(), cacheControl: res.headers.get("cache-control") };
}

describe("§126 — an Overpass 200 carrying a runtime-error remark is a failed read", () => {
  for (const [i, c] of REMARK_CASES.entries()) {
    it(`X${i + 1} GET /discovery, ${c.name}: partial, ["overpass"], upstream_unavailable; the truncated rows are not served; never cached`, async () => {
      use(world());
      overpassJson = () => c.body;
      const body = await get(COLD);
      assert.ok(body.places.length >= 1, "the curated row is real and kept");
      assert.ok(body.refusal, `an Overpass ${c.name} must be on the envelope: ${JSON.stringify(body).slice(0, 300)}`);
      assert.deepEqual(body.refusal.failedSources, ["overpass"]);
      assert.equal(body.refusal.code, "overpass_unavailable");
      assert.equal(body.refusal.class, "upstream_unavailable");
      assert.equal(body.refusal.coverage, "partial");
      assert.ok(!body.places.some((p: any) => p.name === "OSM Taco"), "a truncated set is not served as the nearest places");
      await settle();
      assert.equal(_hasTestCacheEntry("miami:food:10"), false, "Cache A holds no failed read");
      assert.equal(l2Writes().length, 0, "L2 holds no failed read");
      overpassJson = null;
      const healthy = await get(COLD);
      assert.ok(healthy.places.some((p: any) => p.name === "OSM Taco"), "the next healthy request reads Overpass again");
      assert.equal(healthy.refusal, undefined);
    });
  }

  for (const c of REMARK_CASES) {
    it(`X3 the feed, ${c.name}: "overpass" is a failed source`, async () => {
      use(world());
      overpassJson = () => c.body;
      const body = await get(FEED);
      assert.equal(body.refusal?.coverage, "partial", JSON.stringify(body.refusal));
      assert.ok(body.refusal.failedSources.includes("overpass"));
      assert.ok(!body.places.some((p: any) => p.name === "OSM Taco"));
    });
  }

  for (const [i, c] of REMARK_CASES.entries()) {
    it(`X4 counts, ${c.name}: refused, and no public cache header`, async () => {
      use(world());
      overpassJson = () => c.body;
      const { body, cacheControl } = await getRaw(`/discovery/counts?destination=Porto${i}&lat=41.15&lng=-8.61&radiusKm=10`);
      assert.deepEqual(body.counts, {}, JSON.stringify(body));
      assert.equal(body.refusal?.coverage, "nothing");
      assert.ok(!(cacheControl ?? "").includes("public"), `a failed count set is not cacheable: ${cacheControl}`);
    });
  }

  for (const [name, data] of [
    ["a remark in no Overpass form", { elements: [], remark: "Dispatcher busy, try later" }],
    ["a 200 JSON body with no elements array", { error: "upstream proxy" }],
    ["an informational remark followed by an error", { ...TACO, remark: "runtime remark: Timeout is 20 and maxsize is 536870912.\nruntime error: Query timed out in \"query\" at line 3 after 21 seconds." }],
    ["a remark that is not a string", { elements: [], remark: { text: "runtime error" } }],
    ["a JSON null body", null],
  ] as const) {
    it(`X5 fail-closed, ${name}: a failed read`, async () => {
      use(world());
      overpassJson = () => data;
      const body = await get(COLD);
      assert.deepEqual(body.refusal?.failedSources, ["overpass"], JSON.stringify(body.refusal));
      await settle();
      assert.equal(_hasTestCacheEntry("miami:food:10"), false);
    });
  }

  for (const [name, data] of [
    ["no remark", TACO],
    ["an informational `runtime remark:`", { ...TACO, remark: "runtime remark: Timeout is 20 and maxsize is 536870912." }],
    ["an empty remark", { ...TACO, remark: "" }],
  ] as const) {
    it(`C2/C3 CONTROL: a 200 with elements and ${name} is served, cached in A and L2, and counted publicly`, async () => {
      use(world());
      overpassJson = () => data;
      const body = await get(COLD);
      assert.equal(body.refusal, undefined, JSON.stringify(body.refusal));
      assert.ok(body.places.some((p: any) => p.name === "OSM Taco"));
      await settle();
      assert.equal(_hasTestCacheEntry("miami:food:10"), true, "a complete answer is cached in A");
      assert.ok(l2Writes().length >= 1, "and in L2");
      const feed = await get(FEED);
      assert.equal(feed.refusal, undefined);
      const { body: counts, cacheControl } = await getRaw(`/discovery/counts?destination=Braga${name.length}&lat=41.55&lng=-8.42&radiusKm=10`);
      assert.equal(counts.refusal, undefined, JSON.stringify(counts));
      assert.equal(cacheControl, "public, no-cache");
    });
  }
});

describe("§126 — the stale-L2 background revalidation does not write a truncated city", () => {
  function staleL2World(): WorldState {
    const s = world();
    const past = new Date(Date.now() - 60_000).toISOString();
    s.tables.discovery_cache = [{
      cache_key: "miami:food:10", destination: "Miami", category: "food", radius_km: 10,
      places: [{ id: "osm/node/5", name: "Old Cafe", category: "food", type: null, description: null, distanceKm: 1,
        lat: 25.77, lng: -80.19, tags: [], address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null }],
      cached_at: new Date(Date.now() - 3 * 3_600_000).toISOString(), expires_at: past,
      geocode_lat: 25.77, geocode_lng: -80.19, geocode_display: "Miami",
    }];
    s.tables.discovery_geocode_cache = [{ location_key: "miami", lat: 25.77, lng: -80.19, display_name: "Miami", expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
    return s;
  }

  it("X6 a stale L2 hit revalidated against a truncated, remarked answer writes nothing", async () => {
    use(staleL2World());
    overpassJson = () => ({ ...TACO, remark: MEMORY_REMARK });
    const body = await get(COLD);
    assert.ok(body.places.some((p: any) => p.name === "Old Cafe"), "the stale entry is served, as stale-while-revalidate does");
    await settle(); await settle();
    assert.equal(l2Writes().length, 0, "the truncated answer is not written to L2");
  });

  it("C4 CONTROL: the same stale hit revalidated against a whole answer is rewritten", async () => {
    use(staleL2World());
    overpassJson = () => TACO;
    await get(COLD);
    await settle(); await settle();
    assert.ok(l2Writes().some((x) => JSON.stringify(x.payload).includes("OSM Taco")), "the background refresh wrote the fresh city");
  });
});


describe("background warm-up during an upstream outage", () => {
  it("stops after three consecutive unusable responses, including refusals delivered over HTTP 200", async () => {
    const { warmUpDiscoveryCache } = await import("../lib/discoveryWarmup.js");
    const requests: URL[] = [];
    const previous = globalThis.fetch;
    globalThis.fetch = async input => {
      requests.push(new URL(String(input)));
      const missed = requests.length === 2
        ? { coverage: "partial", failedSources: ["overpass"] }
        : { coverage: "nothing", failedSources: ["discovery_places", "overpass"] };
      return Response.json({ total: missed.coverage === "partial" ? 1 : 0, places: [], refusal: missed });
    };
    try {
      await warmUpDiscoveryCache(3100);
      assert.deepEqual(requests.map(u => u.searchParams.get("category")), ["food", "nightlife", "activities"]);
      assert.ok(requests.every(u => u.searchParams.get("countOnly") === "1"));
    } finally {
      globalThis.fetch = previous;
    }
  });
});

describe("staging's OpenStreetMap place provider", () => {
  let originalEnvironment: string | undefined;
  beforeEach(() => {
    originalEnvironment = process.env.PORTAVA_DEPLOYMENT_ENV;
    process.env.PORTAVA_DEPLOYMENT_ENV = "beta";
    const db = world({ errorTables: ["places"] });
    db.tables.discovery_places = [];
    use(db);
  });
  afterEach(() => {
    if (originalEnvironment === undefined) delete process.env.PORTAVA_DEPLOYMENT_ENV;
    else process.env.PORTAVA_DEPLOYMENT_ENV = originalEnvironment;
  });

  it("geocodes the destination, serves named in-radius OSM places with an empty place catalog, and reuses them for counts", async t => {
    const urls: URL[] = [];
    const otherFetch = globalThis.fetch;
    const feature = (id: number, value: string, lon: number, name = "Test Café") => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, 25.77] },
      properties: { osm_type: "W", osm_id: id, osm_key: "amenity", osm_value: value, name, street: "Sample Street" },
    });
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const url = new URL(String(args[0]));
      if (url.hostname !== "photon.komoot.io") return otherFetch(...args);
      urls.push(url);
      const features = url.pathname === "/api" ? [feature(10, "city", -80.19, "Photon Test City")] : [
        feature(101, "cafe", -80.19), feature(101, "cafe", -80.19), feature(102, "bar", -80.19), feature(103, "cafe", 0),
      ];
      return Response.json({ type: "FeatureCollection", features });
    });
    const query = "/discovery?destination=Photon%20Test%20City&category=food&radiusKm=1";
    const page = await get(query);
    assert.deepEqual(page.places.map((p: { id: string }) => p.id), ["way/101"], JSON.stringify(page.refusal));
    assert.equal(page.places[0].name, "Test Café");
    assert.equal(page.refusal.coverage, "partial");
    assert.ok(!page.refusal.failedSources.includes("overpass"));
    const count = await get(query + "&countOnly=1");
    assert.equal(count.total, 1);
    assert.deepEqual(count.places, []);
    assert.deepEqual(urls.map(u => u.pathname), ["/api", "/reverse"]);
    assert.equal(urls[1]?.searchParams.get("radius"), "1");
    assert.ok(urls[1]?.searchParams.get("include")?.includes("osm.amenity.cafe"));
  });

  it("withholds an external result when current moderation is unreadable", async t => {
    use(world({ errorTables: ["external_place_references"] }));
    const otherFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
      String(args[0]).startsWith("https://photon.komoot.io/") ? Response.json({
        type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-80.19, 25.77] },
          properties: { name: "Test Cafe", osm_id: 101, osm_type: "N", osm_key: "amenity", osm_value: "cafe" } }],
      }) : otherFetch(...args));
    const page = await get(COLD);
    assert.ok(!page.places.some((p: { id: string }) => p.id === "node/101"));
    assert.ok(page.refusal.failedSources.includes("canonical_place_governance"));
    assert.ok(!page.refusal.failedSources.includes("overpass"));
  });

  it("uses Overpass on a malformed Photon response, and reports an outage when both fail", async t => {
    const otherFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
      String(args[0]).startsWith("https://photon.komoot.io/") ? Response.json({ features: [] }) : otherFetch(...args));
    const page = await get(COLD);
    assert.ok(page.places.some((p: { name: string }) => p.name === "OSM Taco"), JSON.stringify(page.refusal));
    _clearTestCacheEntry("miami:food:10");
    overpass = "throws";
    const unavailable = await get(COLD.replace("radiusKm=10", "radiusKm=2"));
    assert.deepEqual(unavailable.places, []);
    assert.equal(unavailable.refusal?.coverage, "partial");
    assert.ok(unavailable.refusal.failedSources.includes("overpass"));
  });
});

describe("public Discovery category badges", () => {
  const counts = "/discovery/counts?destination=Miami&lat=25.77&lng=-80.19&radiusKm=10";

  it("matches public food cards across canonical additions and later moderation of a cached map place", async () => {
    const state = world();
    const id = "81111111-1111-4111-8111-000000000001";
    const canonical = { id, name: "Registry Bistro", primary_category: "food", city: "Miami", status: "active",
      moderation_status: "visible", merged_into_place_id: null, latitude: 25.77, longitude: -80.19 };
    state.tables.places = [canonical];
    use(state);
    const initial = await get(COLD);
    assert.ok(initial.places.some((p: { name: string }) => p.name === canonical.name));
    assert.equal((await get(counts)).counts.food, initial.total);
    canonical.moderation_status = "withheld";
    state.tables.external_place_references = [{ provider: "osm", provider_place_id: "node/71", place_id: id }];
    const afterHold = await get(COLD);
    assert.equal(afterHold.total, initial.total - 2);
    assert.equal((await get(counts)).counts.food, afterHold.total);
  });

  it("omits the food badge when its map aliases cannot be checked", async () => {
    use(world({ errorTables: ["external_place_references"] }));
    const body = await get(counts);
    assert.equal(body.counts.food, undefined);
    assert.ok(body.refusal.failedSources.includes("food"));
  });
});

describe("bulk badge provider traffic", () => {
  it("skips map lookups for categories whose required directory is offline", async () => {
    use(world({ errorTables: ["discovery_places"] }));
    let calls = 0;
    overpassJson = () => { calls++; return { elements: [] }; };
    const response = await get("/discovery/counts?destination=BadgeOutage&lat=25.77&lng=-80.19&radiusKm=1");
    assert.equal(response.refusal.code, "category_counts_failed");
    assert.equal(calls, 0);
  });

  it("spaces a cold staging badge request across categories", async t => {
    use(world());
    const prev = process.env.PORTAVA_DEPLOYMENT_ENV;
    process.env.PORTAVA_DEPLOYMENT_ENV = "beta";
    t.after(() => { if (prev === undefined) delete process.env.PORTAVA_DEPLOYMENT_ENV; else process.env.PORTAVA_DEPLOYMENT_ENV = prev; });
    const otherFetch = globalThis.fetch;
    let active = 0, peak = 0, calls = 0;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      if (!String(args[0]).startsWith("https://photon.komoot.io/")) return otherFetch(...args);
      calls++; active++; peak = Math.max(peak, active);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      return Response.json({ type: "FeatureCollection", features: [] });
    });
    const response = await get("/discovery/counts?destination=BadgeSpacing&lat=25.77&lng=-80.19&radiusKm=1");
    assert.equal(response.refusal, undefined);
    assert.equal(calls, 7);
    assert.equal(peak, 1);
  });
});

describe("mixed-feed place eligibility", () => {
  it("serves a canonical place, then removes its withheld map alias before pagination", async () => {
    const state = world();
    const id = "81111111-1111-4111-8111-000000000002";
    const venue = { id, name: "Mixed Feed Bistro", primary_category: "food", city: "Miami", status: "active",
      moderation_status: "visible", merged_into_place_id: null, latitude: 25.77, longitude: -80.19 };
    state.tables.places = [venue];
    use(state);
    const initial = await get(FEED);
    assert.ok(initial.places.some((p: { name: string }) => p.name === venue.name));
    assert.ok(initial.places.some((p: { id: string }) => p.id === "node/71"));
    venue.moderation_status = "withheld";
    state.tables.external_place_references = [{ provider: "osm", provider_place_id: "node/71", place_id: id }];
    const page = await get(FEED + "&limit=1");
    assert.equal(page.total, initial.total - 2);
    assert.equal(page.places.length, 1);
    assert.ok(![venue.name, "OSM Taco"].includes(page.places[0].name));
    assert.equal(page.nextCursor, null);
  });

  it("honors the signed-in viewer's dismissal on the feed", async () => {
    const state = world();
    state.tables.rank_events = [{ user_id: VIEWER, surface: "discovery", outcome: "dismiss", item_id: "node/71", served_at: new Date().toISOString() }];
    use(state);
    const hidden = await get(FEED);
    assert.ok(hidden.places.length > 0);
    assert.ok(!hidden.places.some((p: { id: string }) => p.id === "node/71"));
  });
});

describe("city-only discovery distances", () => {
  for (const cacheLevel of ["L1", "L2_fresh", "L2_stale"]) {
    it(`keeps the destination distance on a ${cacheLevel} hit and gives supplied traveler coordinates precedence`, async () => {
      const state = world();
      state.tables.discovery_geocode_cache = [{ location_key: "miami", lat: 25.77, lng: -80.19,
        display_name: "Miami", expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
      const venue = { id: "81111111-1111-4111-8111-000000000003", name: "Distance Bistro", primary_category: "food",
        city: "Miami", status: "active", moderation_status: "visible", merged_into_place_id: null, latitude: 25.78, longitude: -80.19 };
      state.tables.places = [venue];
      if (cacheLevel !== "L1") {
        const fresh = cacheLevel === "L2_fresh";
        state.tables.discovery_cache = [{ cache_key: "miami:food:10", destination: "Miami", category: "food", radius_km: 10,
          places: [], cached_at: new Date(Date.now() - (fresh ? 30_000 : 3 * 3_600_000)).toISOString(),
          expires_at: new Date(Date.now() + (fresh ? 60_000 : -60_000)).toISOString(), geocode_lat: 25.77, geocode_lng: -80.19 }];
      }
      use(state);
      const distance = (body: { places: { name: string; distanceKm: number | null }[] }) =>
        body.places.find(place => place.name === venue.name)?.distanceKm;
      if (cacheLevel === "L1") assert.equal(distance(await get(COLD)), 1.1);
      const cityOnly = "/discovery?destination=Miami&category=food&radiusKm=10&sortBy=nearest";
      const cached = await get(cityOnly);
      assert.equal(cached.meta.cacheLevel, cacheLevel);
      assert.equal(distance(cached), 1.1);
      const fromTraveler = await get(cityOnly + "&userLat=25.78&userLng=-80.19");
      assert.equal(distance(fromTraveler), 0);
    });
  }
});

describe("named destination cache isolation", () => {
  for (const previous of ["L1", "L2_fresh", "L2_stale", "L2_without_center"]) {
    it(`resolves a name-only search independently of an earlier ${previous} map center`, async () => {
      const state = world();
      const city = "Springfield" + previous;
      const key = city.toLowerCase() + ":food:1";
      const query = "/discovery?category=food&radiusKm=1&destination=" + city;
      state.tables.discovery_geocode_cache = [{ location_key: city.toLowerCase(), lat: 39.80, lng: -89.64,
        display_name: city, expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
      const past = new Date(Date.now() - 3 * 3_600_000).toISOString();
      if (previous !== "L1") {
        state.tables.discovery_cache = [{ cache_key: key, category: "food", destination: city, radius_km: 1,
          cached_at: past, expires_at: previous === "L2_stale" ? past : new Date(Date.now() + 60_000).toISOString(),
          geocode_lat: previous === "L2_without_center" ? null : 42.10, geocode_lng: previous === "L2_without_center" ? null : -72.59,
          places: [{ id: "node/72", name: "Eastern cafe", category: "food", tags: ["cafe"], lat: 42.10, lng: -72.59 }] }];
      }
      use(state);
      overpassJson = q => q.includes("39.8,-89.64")
        ? overpassBody([{ id: 71, name: "Midwest cafe", lat: 39.80, lon: -89.64 }])
        : overpassBody([{ id: 72, name: "Eastern cafe", lat: 42.10, lon: -72.59 }]);
      if (previous === "L1") {
        const selected = await get(query + "&lat=42.10&lng=-72.59");
        assert.ok(selected.places.some((p: { name: string }) => p.name === "Eastern cafe"));
      }
      const named = await get(query);
      const mapPlaces = (body: typeof named) => body.places.filter((p: { id: string }) => p.id.startsWith("node/")).map((p: { name: string }) => p.name);
      assert.deepEqual(mapPlaces(named), ["Midwest cafe"]);
      assert.equal(named.meta.cacheLevel, "miss");
      const repeated = await get(query);
      assert.equal(repeated.meta.cacheLevel, "L1");
      assert.deepEqual(mapPlaces(repeated), ["Midwest cafe"]);
    });
  }

  it("withholds a same-name warm page when the requested city's geocode fails", async () => {
    use(world());
    const query = "/discovery?category=food&radiusKm=1&destination=SpringfieldOffline";
    const selected = await get(query + "&lat=42.1&lng=-72.59");
    assert.ok(selected.places.some((p: { id: string }) => p.id === "node/71"));
    const unresolved = await get(query);
    assert.deepEqual(unresolved.places, []);
    assert.equal(unresolved.refusal.class, "upstream_unavailable");
    assert.equal(unresolved.meta.cacheLevel, "error");
    const selectedAgain = await get(query + "&lat=42.1&lng=-72.59");
    assert.equal(selectedAgain.meta.cacheLevel, "L1");
    assert.ok(selectedAgain.places.some((p: { id: string }) => p.id === "node/71"));
  });
});

describe("name-only badge/list/feed parity", () => {
  it("binds badge writes, list reads, and mixed feed reads to the requested Springfield", async () => {
    const city = "SpringfieldParity";
    const state = world();
    state.tables.discovery_places = [];
    state.tables.discovery_geocode_cache = [{ location_key: city.toLowerCase(), lat: 39.8, lng: -89.64, display_name: city, expires_at: new Date(Date.now() + 3_600_000).toISOString() }];
    use(state);
    const eastern = { id: 72, name: "Eastern cafe", lat: 42.1, lon: -72.59 };
    const midwest = [{ id: 71, name: "Midwest cafe", lat: 39.8, lon: -89.64 }, { id: 73, name: "Midwest diner", lat: 39.8, lon: -89.64 }];
    overpassJson = q => overpassBody(q.includes("39.8,-89.64") ? midwest : [eastern]);
    const area = "?destination=" + city + "&radiusKm=1";
    const east = "&lat=42.1&lng=-72.59";
    assert.equal((await get("/discovery/counts" + area + east)).counts.food, 1);
    const list = (tail: string) => get("/discovery" + area + "&category=food" + tail);
    const feed = (tail: string) => get("/discovery/feed" + area + "&category=food&includePosts=0" + tail);
    const names = (body: any) => body.places.map((p: { name: string }) => p.name).sort();
    const fromBadge = await list(east);
    assert.equal(fromBadge.meta.cacheLevel, "L1");
    assert.deepEqual(names(fromBadge), ["Eastern cafe"]);
    assert.deepEqual(names(await feed(east)), names(fromBadge));
    assert.deepEqual(names(await feed("")), ["Midwest cafe", "Midwest diner"]);
    assert.equal((await get("/discovery/counts" + area)).counts.food, 2);
    const named = await list("");
    assert.equal(named.meta.cacheLevel, "L1");
    assert.deepEqual(names(named), ["Midwest cafe", "Midwest diner"]);
    assert.deepEqual(names(await list(east)), ["Eastern cafe"]);
  });
});

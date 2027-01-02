/**
 * Doors that tied a hidden gem to its place without showing the gem (chat 08,
 * after CX2 / CX3 / CX13):
 *
 *   1. The protection round a gem was a circle. Moving one's own memory and
 *      reading it from a second account found the centre, the exact point.
 *   2. The Wall named the exact place of approximate and reveal-after-* gems.
 *   3. visual-coverage answered 403 for exactly the places that hold a gem.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemPlaceSignals.test.ts
 */
import { describe, it, after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { gemCeilingForItem, type RestrictiveGem } from "../lib/mediaLocationVisibility.js";
import memoriesRouter from "../routes/memories.js";
import mediaViewRequestRouter from "../routes/mediaViewRequest.js";
import { buildGemLiveCandidates } from "../services/wall/LiveForYouService.js";
import { _internal, shouldAttachContextThread } from "../services/wall/ContextThreadService.js";
import { orPredicate } from "./helpers/postgrestOrFilter.js";

type Point = { lat: number; lng: number };
type Row = Record<string, any>;

const EARTH_M = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
/** The point `metres` away in direction `bearing`, on the sphere: also over a pole and past 180 degrees. */
function step(from: Point, bearing: number, metres: number): Point {
  const d = metres / EARTH_M, b = rad(bearing), la = rad(from.lat);
  const lat = Math.asin(Math.min(1, Math.max(-1, Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b))));
  const lng = rad(from.lng) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat));
  return { lat: deg(lat), lng: ((((deg(lng) + 180) % 360) + 360) % 360) - 180 };
}
function metres(a: Point, b: Point): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const gemAt = (p: Point | null, over: Partial<RestrictiveGem> = {}): RestrictiveGem => ({
  canonical_place_id: null, sensitivity_level: "protected",
  latitude: p?.lat ?? null, longitude: p?.lng ?? null, approx_latitude: null, approx_longitude: null, ...over,
});

/**
 * The reviewer's attack: scan the town until an answer is yes, then halve the
 * step at each of the four edges and take the middle. `ask` is one move of
 * one's own memory and one look from the second account.
 */
async function locate(ask: (p: Point) => boolean | Promise<boolean>, town: Point): Promise<{ found: Point; answers: boolean[] }> {
  const answers: boolean[] = [];
  const q = async (p: Point) => { const a = await ask(p); answers.push(a); return a; };
  let hit: Point | null = null;
  // 400 m apart, so that a 300 m circle cannot fall between the points.
  for (let i = -8; i <= 8 && !hit; i++) for (let j = -8; j <= 8 && !hit; j++) {
    const p = { lat: town.lat + i * 0.0036, lng: town.lng + j * 0.0037 };
    if (await q(p)) hit = p;
  }
  assert.ok(hit, "the scan must reach the protected area, or the probe shows nothing");
  const edge = async (from: Point, dLat: number, dLng: number) => {
    let inside = 0, outside = 0.1;
    for (let n = 0; n < 40; n++) {
      const mid = (inside + outside) / 2;
      if (await q({ lat: from.lat + dLat * mid, lng: from.lng + dLng * mid })) inside = mid; else outside = mid;
    }
    return inside;
  };
  const north = hit.lat + (await edge(hit, 1, 0)), south = hit.lat - (await edge(hit, -1, 0));
  const lat = (north + south) / 2;
  const east = hit.lng + (await edge({ lat, lng: hit.lng }, 0, 1)), west = hit.lng - (await edge({ lat, lng: hit.lng }, 0, -1));
  return { found: { lat, lng: (east + west) / 2 }, answers };
}

// Three gems of one cell (15.88..15.90 north) and one of the next cell.
const TOWN: Point = { lat: 15.885, lng: 108.335 };
const G1: Point = { lat: 15.880123, lng: 108.338456 };
const G2: Point = { lat: 15.8987, lng: 108.3329 };
const G3: Point = { lat: 15.8894, lng: 108.3401 };

describe("near a protected gem: only its cell can be learned", () => {
  for (const level of ["protected", "reveal_after_save", "reveal_after_acceptance"]) {
    it(`${level}: hundreds of answers are the same wherever in the cell the gem is`, async () => {
      const run = (g: Point) => locate((p) => gemCeilingForItem([gemAt(g, { sensitivity_level: level })], p) !== null, TOWN);
      const [a, b, c] = [await run(G1), await run(G2), await run(G3)];
      assert.ok(a.answers.length > 160, `only ${a.answers.length} questions were asked`);
      assert.deepEqual(a.answers, b.answers);
      assert.deepEqual(a.answers, c.answers);
      assert.deepEqual(a.found, b.found);
      // What the attacker is left with is the middle of the cell, not the gem.
      for (const g of [G1, G2]) assert.ok(metres(a.found, g) > 500, `${metres(a.found, g)} m from the gem`);
    });
  }

  it("the same for the centre of an approximate gem, and for its exact point when no centre is stored", async () => {
    const centre = (g: Point) => gemAt({ lat: 1, lng: 1 }, { sensitivity_level: "approximate", approx_latitude: g.lat, approx_longitude: g.lng });
    const bare = (g: Point) => gemAt(g, { sensitivity_level: "approximate" });
    for (const make of [centre, bare]) {
      const run = (g: Point) => locate((p) => gemCeilingForItem([make(g)], p) !== null, TOWN);
      assert.deepEqual((await run(G1)).answers, (await run(G2)).answers);
    }
    assert.equal(gemCeilingForItem([bare(G1)], G1), "neighborhood", "the app stores no centre, and such a gem had no protection by position at all");
    assert.equal(gemCeilingForItem([centre(G1)], { lat: 1, lng: 1 }), null, "with a centre, the exact point stays out of the answer");
  });

  it("a gem in another cell gives other answers, so the comparison above can fail", async () => {
    const run = (g: Point) => locate((p) => gemCeilingForItem([gemAt(g)], p) !== null, TOWN);
    assert.notDeepEqual((await run(G1)).answers, (await run({ lat: G1.lat - 0.002, lng: G1.lng })).answers);
  });
});

describe("near a protected gem: nothing that was protected loses it", () => {
  const LATS = [0, 0.00001, 15.88, 15.8999999, 15.9, -33.86, 59.99, 69.6, 82.24, 82.3, 85, 88.7, 89.9, 89.95, 89.97, 89.98, 89.99, 89.9999, 90, -82.3, -89.96, -89.98, -89.9999, -90];
  const LNGS = [0, 108.3399999, 108.34, 179.9999, 180, -180, -179.9999, 179.98, -0.00001];
  const check = (make: (p: Point) => RestrictiveGem, radius: number) => {
    let n = 0;
    for (const lat of LATS) for (const lng of LNGS) for (let bearing = 0; bearing < 360; bearing += 7.5) for (const part of [0, 0.5, 0.999]) {
      const g = { lat, lng }, p = step(g, bearing, radius * part);
      assert.ok(metres(g, p) <= radius, "the probe point itself must lie in the old circle");
      assert.notEqual(gemCeilingForItem([make(g)], p), null, `gem ${lat},${lng}: ${radius * part} m at ${bearing} degrees (${p.lat},${p.lng}) is not protected`);
      n++;
    }
    assert.ok(n > 10_000);
  };
  it("300 m round an exact point: across cell edges, at the 180th meridian and at the poles", () => check((p) => gemAt(p), 300));
  it("1500 m round an approximate gem's centre, the same", () =>
    check((p) => gemAt(null, { sensitivity_level: "approximate", approx_latitude: p.lat, approx_longitude: p.lng }), 1500));

  it("it stays local: 10 km away nothing is protected, in every latitude where that is another cell", () => {
    for (const lat of [0, 15.88, -33.86, 60, 70, 82.3]) for (let bearing = 0; bearing < 360; bearing += 15) {
      assert.equal(gemCeilingForItem([gemAt({ lat, lng: 179.99 })], step({ lat, lng: 179.99 }, bearing, 10_000)), null, `${lat} ${bearing}`);
    }
  });

  it("the linked place still decides, wherever the item says it is", () => {
    const g = gemAt(G1, { canonical_place_id: "place-1" });
    assert.equal(gemCeilingForItem([g], { placeId: "place-1", lat: 0, lng: 0 }), "city");
    assert.equal(gemCeilingForItem([g], { placeId: "place-2", lat: 0, lng: 0 }), null);
  });
});

// ── HTTP ────────────────────────────────────────────────────────────────────

const AUTHOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const READER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEMORY = "11111111-1111-4111-8111-111111111111";
const PLACE = "22222222-2222-4222-8222-222222222222";
const PLAIN = "33333333-3333-4333-8333-333333333333";

interface World { tables: Record<string, Row[]>; failing: Set<string>; reads: string[] }

/** Applies the filters it is given, and counts what it matched: enough for the key-paged gem read. */
function client(world: World): any {
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let limit = Infinity;
    const answer = (one: boolean) => {
      world.reads.push(table);
      if (world.failing.has(table)) return { data: null, error: { message: "unreadable" }, count: null };
      const rows = (world.tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
      return { data: one ? rows[0] ?? null : rows.slice(0, limit), error: null, count: rows.length };
    };
    const b: any = {
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; },
      neq: (c: string, v: unknown) => { tests.push((r) => r[c] !== v); return b; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
      or: (text: string) => { tests.push(orPredicate(text)); return b; },
      gt: (c: string, v: any) => { tests.push((r) => r[c] > v); return b; },
      limit: (n: number) => { limit = n; return b; },
      insert: (row: Row) => { (world.tables[table] ??= []).push({ id: `new-${table}`, ...row }); return b; },
      maybeSingle: async () => answer(true),
      single: async () => answer(true),
      then: (ok: any, no: any) => Promise.resolve(answer(false)).then(ok, no),
    };
    for (const chained of ["select", "order", "range", "not", "is", "lt", "lte", "gte", "ilike"]) b[chained] = () => b;
    return b;
  };
  return {
    from,
    rpc: async () => ({ data: null, error: { message: "no such function" } }),
    auth: { getUser: async (token: string) => ({ data: { user: { id: token === "author" ? AUTHOR : READER } }, error: null }) },
  };
}

const gemRow = (over: Row): Row => ({
  id: "44444444-4444-4444-8444-444444444444", status: "active", visibility: "public", sensitivity_level: "protected",
  city: "Hoi An", canonical_place_id: null, roam_gem_place_key: over.canonical_place_id ?? null,
  latitude: null, longitude: null, approx_latitude: null, approx_longitude: null, ...over,
});
const people = () => [AUTHOR, READER].map((id) => ({ id, account_status: "active", name: id.slice(0, 4), handle: id.slice(0, 4), avatar_url: null }));

let base = "";
let server: http.Server;
let world: World;
const use = (tables: Record<string, Row[]>, failing: string[] = []) => {
  world = { tables: { profiles: people(), ...tables }, failing: new Set(failing), reads: [] };
  _resetRateLimit();
  _setTestClient(client(world), true);
};
async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method, headers: { authorization: "Bearer reader", "content-type": "application/json", connection: "close" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== "date"));
  return { status: res.status, headers, text: await res.text() };
}

describe("over HTTP", () => {
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {} }; next(); });
    app.use(memoriesRouter);
    app.use(mediaViewRequestRouter);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => {
    _setTestClient(null, false);
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  });

  it("GET /memories/:id: the moved memory gives the same answers for two gems of one cell", async () => {
    const run = (g: Point) => {
      const memory: Row = {
        id: MEMORY, owner_id: AUTHOR, title: "t", caption: null, visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
        trip_id: null, event_id: null, place_id: null, canonical_location_id: null, location_city: "Hoi An", location_country: "Vietnam",
        location_lat: null, location_lng: null, starts_at: null, ends_at: null, state: "published",
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      };
      use({ memories: [memory], hidden_gems: [gemRow({ latitude: g.lat, longitude: g.lng, visibility: "private" })] });
      return locate(async (p) => {
        memory.location_lat = p.lat; memory.location_lng = p.lng; // what PATCH /memories/:id stores
        const res = await call("GET", `/memories/${MEMORY}`);
        assert.equal(res.status, 200, res.text);
        const seen = JSON.parse(res.text).memory;
        return !(seen.locationLat === p.lat && seen.locationLng === p.lng);
      }, TOWN);
    };
    const a = await run(G1), b = await run(G2);
    assert.ok(a.answers.length > 160 && a.answers.includes(true) && a.answers.includes(false));
    assert.deepEqual(a, b);
  });

  const coverage = (id: string, query = "") => call("GET", `/v1/media/places/${id}/visual-coverage${query}`);
  const observed = (id: string) => ({ subject_id: id, claim_type: "crowd.level", capture_surface: "moment", observed_at: "2026-01-01T00:00:00.000Z" });

  for (const level of ["protected", "approximate", "reveal_after_save", "reveal_after_acceptance"]) {
    it(`visual-coverage: the place of a ${level} gem answers as a place nobody has observed`, async () => {
      for (const over of [{}, { status: "pending" }, { status: "hidden" }, { visibility: "private" }, { visibility: "circle_only" }]) {
        const gem = gemRow({ canonical_place_id: PLACE, sensitivity_level: level, ...over });
        for (const query of ["", "?city=Hoi%20An", "?claimFamily=queue.length"]) {
          use({ hidden_gems: [gem], intel_observations: [observed(PLACE)] });
          const held = await coverage(PLACE, query), heldReads = world.reads;
          use({ hidden_gems: [gem], intel_observations: [observed(PLACE)] });
          const never = await coverage(PLAIN, query);
          assert.deepEqual(held, never, "same status, headers and body");
          assert.deepEqual(heldReads, world.reads, "and the same reads, so not even the time differs by one");
          assert.equal(held.status, 200);
          assert.deepEqual(JSON.parse(held.text), { coverage: { lastObservedAt: null, ageMinutes: null, lastUpdateLabel: null, stale: true, noCoverage: true } });
        }
      }
    });
  }

  it("visual-coverage: a place with a public gem, or none, still tells when it was last seen", async () => {
    use({ hidden_gems: [gemRow({ canonical_place_id: PLACE, sensitivity_level: "public" })], intel_observations: [observed(PLACE), observed(PLAIN)] });
    for (const id of [PLACE, PLAIN]) assert.equal(JSON.parse((await coverage(id)).text).coverage.noCoverage, false);
  });

  it("visual-coverage: an unreadable gem check is an error to retry, the same for every place", async () => {
    use({ hidden_gems: [gemRow({ canonical_place_id: PLACE })] }, ["hidden_gems"]);
    const held = await coverage(PLACE), plain = await coverage(PLAIN);
    assert.deepEqual(held, plain);
    assert.equal(held.status, 503);
    const body = JSON.parse(held.text);
    assert.deepEqual([body.error, body.retryable], ["degraded_unavailable", true]);
    assert.ok(!world.reads.includes("intel_observations"));
  });

  /** The id of a request follows from its place, which the caller names; everything else has to be the same. */
  const ask = async (subjectId: string, question = "Is it busy?") => {
    const { status, headers, text } = await call("POST", "/v1/media/view-requests", { subjectId, claimFamily: "crowd.level", question, city: "Hoi An" });
    return { status, headers: { ...headers, etag: undefined }, text: text.replace(/"requestId":"[0-9a-f-]{36}"/, '"requestId":"its id"') };
  };
  const flag = { feature_flags: [{ flag: "media_request_a_view_enabled", enabled: true }] };

  it("POST view-requests: a protected place is answered as an ordinary one, and nobody is given the request", async () => {
    const run = async (id: string) => {
      use({ ...flag, hidden_gems: [gemRow({ canonical_place_id: PLACE })] });
      return { answers: [await ask(id), await ask(id), await ask(id, "Is it raining?")], reads: world.reads, tasks: world.tables.intel_mission_candidates! };
    };
    const held = await run(PLACE), plain = await run(PLAIN);
    assert.deepEqual(held.answers, plain.answers, "the first is taken, the same again gets its answer, and another one is a duplicate, for both");
    assert.deepEqual(held.answers.map((a) => a.status), [201, 201, 409]);
    assert.deepEqual(held.reads, plain.reads);
    assert.doesNotMatch(held.answers[0]!.text, /protect|gem|hidden|safe|quiet/i);
    assert.deepEqual([held.tasks.map((t) => t.status), plain.tasks.map((t) => t.status)], [["aborted"], ["candidate"]]);
  });

  it("POST view-requests: a check that did not run is an error to retry, not a word about the place", async () => {
    use({ ...flag, hidden_gems: [] }, ["hidden_gems"]);
    const res = await ask(PLAIN);
    assert.equal(res.status, 503);
    assert.equal(JSON.parse(res.text).retryable, true);
    assert.equal(world.tables.media_view_requests, undefined);
  });
});

// ── The Wall ────────────────────────────────────────────────────────────────

describe("the Wall names a place as a gem only when the gem is public", () => {
  const NOW = new Date("2026-09-01T12:00:00.000Z");
  const place = { placeId: PLACE, name: "Exact Cafe", city: "Hoi An", country: "VN" };
  const row = (over: Row = {}): Row => ({
    id: "gem-1", canonical_place_id: PLACE, status: "active", visibility: "public", sensitivity_level: "public",
    verification_level: "community", crowd_level: "quiet", save_count: 0, visit_count: 0,
    updated_at: "2026-09-01T11:00:00.000Z", latitude: 15.88, longitude: 108.33, approx_latitude: 15.9, approx_longitude: 108.3, image_url: null, ...over,
  });
  /** `filtering` off: a database that returns the rows whatever it is asked, for the rule on the rows alone. */
  const db = (rows: Row[], filtering: boolean) => {
    const inner = client({ tables: { hidden_gems: rows }, failing: new Set(), reads: [] });
    if (filtering) return inner;
    return { from: (table: string) => {
      const b = inner.from(table);
      if (table === "hidden_gems") { b.eq = () => b; b.in = () => b; }
      return b;
    } };
  };
  const strip = (rows: Row[], filtering: boolean) => buildGemLiveCandidates(db(rows, filtering), [place], { now: NOW });
  const thread = (rows: Row[], filtering: boolean) =>
    _internal.readHiddenGemCandidate(db(rows, filtering), { place } as any, { viewerId: READER, now: NOW } as any);

  const NOT_PUBLIC: Array<[string, Row]> = [
    ...["protected", "approximate", "reveal_after_save", "reveal_after_acceptance", "something_new", null, undefined].map(
      (sensitivity_level): [string, Row] => [`sensitivity ${sensitivity_level}`, row({ sensitivity_level })]),
    ...["private", "circle_only", null, undefined].map((visibility): [string, Row] => [`visibility ${visibility}`, row({ visibility })]),
  ];

  it("a public gem is named, on the strip and under a post", async () => {
    for (const filtering of [true, false]) {
      assert.equal((await strip([row()], filtering))[0]?.resolved?.label, "Exact Cafe · Hidden Gem · quiet right now");
      const t = await thread([row()], filtering);
      assert.deepEqual([t?.gate.viewerAuthorized, t?.gate.sensitiveDisclosure], [true, false]);
    }
  });

  for (const [name, gem] of NOT_PUBLIC) {
    it(`${name}: named nowhere, by the query and by the rule on the row`, async () => {
      assert.deepEqual(await strip([gem], true), []);
      assert.deepEqual(await strip([gem], false), []);
      assert.equal(await thread([gem], true), null);
      const t = await thread([gem], false);
      assert.equal(t?.gate.sensitiveDisclosure, true);
      assert.equal(shouldAttachContextThread(t!.gate), false);
    });
  }

  it("a protected gem at the same place does not take the public gem's thread", async () => {
    const t = await thread([row({ id: "gem-0", sensitivity_level: "protected" }), row()], true);
    assert.equal(t?.gate.sensitiveDisclosure, false);
  });
});

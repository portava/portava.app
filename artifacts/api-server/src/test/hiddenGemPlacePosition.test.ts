/**
 * Which place holds a hidden gem must not be told by which place loses its name.
 *
 * The media screens, the posts, the feeds and the Wall withheld the place of a
 * post when that very place was LINKED to a restrictive gem. A town where one
 * cafe has no name while every neighbour has one shows where the gem is. The
 * registered position of the canonical place decides now, in the cells the rest
 * of the protection uses, so all places round a gem are answered alike. The
 * city a post's author wrote plays no part, and no position is ever served.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemPlacePosition.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { gemCeilingAtPlace, gemCeilingForItem, loadGemPlaceContext, type RestrictiveGem } from "../lib/mediaLocationVisibility.js";
import { gemPlaceTest, postPlaceMarkedWithheldFrom } from "../lib/postPlaceDisclosure.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import mediaViewRequestRouter from "../routes/mediaViewRequest.js";
import memoriesRouter from "../routes/memories.js";
import postsRouter from "../routes/posts.js";
import { loadCandidates } from "../routes/wall.js";
import { projectCandidatesProtected } from "../services/media/MediaProjectionService.js";
import { loadPostcardCandidates, loadSharedMomentCandidates } from "../services/wall/WallCandidateLoaders.js";
import { orPredicate } from "./helpers/postgrestOrFilter.js";

type Row = Record<string, any>;
const id = (n: number) => `20000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const READER = id(1);
const AUTHOR = id(2);

/** The gem's own place, two in the cells round it, one 20 km off, and one that has no position. */
const PLACES: Record<string, Row> = {
  gem: { id: id(11), latitude: 16.06312, longitude: 108.21457 },
  sameCell: { id: id(12), latitude: 16.06871, longitude: 108.21123 },
  nextCell: { id: id(13), latitude: 16.08123, longitude: 108.23987 },
  far: { id: id(14), latitude: 16.24456, longitude: 108.21789 },
  bare: { id: id(15), latitude: null, longitude: null },
};
const NAMES = Object.keys(PLACES);
const nameOf = (key: string) => `Cafe ${key}`;
const postOf = (key: string) => id(100 + NAMES.indexOf(key));

const placeRow = (key: string): Row => ({
  ...PLACES[key], name: nameOf(key), city: "Da Nang", country_code: "VN", neighborhood: null, primary_category: "cafe",
  status: "active", moderation_status: "visible", merged_into_place_id: null,
});
const gemRow = (over: Row = {}): Row => {
  const row = {
    id: id(50), status: "active", visibility: "public", sensitivity_level: "protected", city: "Da Nang",
    canonical_place_id: PLACES.gem!.id, latitude: PLACES.gem!.latitude, longitude: PLACES.gem!.longitude,
    approx_latitude: null, approx_longitude: null, ...over,
  };
  return { ...row, roam_gem_place_key: row.canonical_place_id };
};
const author = { id: AUTHOR, account_status: "active", name: "Maya", handle: "maya", username: "maya", display_name: "Maya", full_name: "Maya", avatar_url: null, is_private: false, is_official: false };
/** A post at a place. Its author wrote the name of ANOTHER city, which is not compared with anything. */
const postRow = (key: string, over: Row = {}): Row => ({
  id: postOf(key), author_id: AUTHOR, trip_id: null, content: "Coffee", visibility: "public", status: "active", post_status: "published",
  created_at: "2026-12-01T00:00:00.000Z", published_at: null, updated_at: "2026-12-01T00:00:00.000Z", publish_at: null, category: "food", has_video: false, media_count: 1, media_urls: [],
  location_name: nameOf(key), location_city: "Hoi An", location_country: "Vietnam", location_privacy_mode: "none",
  canonical_place_id: PLACES[key]!.id, location_lat: null, location_lng: null, public_lat: null, public_lng: null, deleted_at: null, profiles: author,
  post_media: [{ id: `${postOf(key)}-m`, media_type: "image", public_url: "https://cdn.example/a.jpg", thumbnail_url: null, duration_seconds: null, width: 10, height: 10, sort_order: 0, processing_status: "ready", moderation_status: null }],
  ...over,
});

/** A public memory that names one of the places. Its author wrote another city here as well. */
const memoryRow = (key: string, over: Row = {}): Row => ({
  id: id(400 + NAMES.indexOf(key)), owner_id: AUTHOR, title: "Coffee", caption: null, visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
  trip_id: null, event_id: null, place_id: PLACES[key]!.id, canonical_location_id: null, location_city: "Hoi An", location_country: "Vietnam",
  location_lat: null, location_lng: null, starts_at: null, ends_at: null, state: "published", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z", ...over,
});
/** A shared moment at a place, of which this person is an accepted member. */
const momentOf = (key: string, who: string): Row => ({
  id: id(500 + NAMES.indexOf(key)), moment_id: id(600 + NAMES.indexOf(key)), user_id: who, status: "accepted", role: "member", updated_at: "2026-12-01T00:00:00.000Z",
  shared_moments: { id: id(600 + NAMES.indexOf(key)), owner_id: AUTHOR, title: "Coffee", status: "active", place_id: PLACES[key]!.id, created_at: "2026-12-01T00:00:00.000Z" },
});

interface World { tables: Record<string, Row[]>; unreadable: Set<string>; reads: string[] }
let world: World;

/** Applies what it is asked, `.or()` included; the operators that only order or bound a page do nothing. */
function client(w: World): any {
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let limit = Infinity;
    const answer = (one: boolean) => {
      w.reads.push(table);
      if (w.unreadable.has(table)) return { data: null, error: { message: `${table} is unreadable` }, count: null };
      const rows = (w.tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
      return { data: one ? rows[0] ?? null : rows.slice(0, limit), error: null, count: rows.length };
    };
    const b: any = {
      eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; },
      neq: (c: string, v: unknown) => { tests.push((r) => r[c] !== v); return b; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
      is: (c: string, v: unknown) => { tests.push((r) => (r[c] ?? null) === v); return b; },
      or: (text: string) => { tests.push(orPredicate(text)); return b; },
      gt: (c: string, v: any) => { tests.push((r) => r[c] > v); return b; },
      limit: (n: number) => { limit = n; return b; },
      insert: (row: Row) => { const stored = { id: `new-${table}`, ...row }; (w.tables[table] ??= []).push(stored); tests.push((r) => r === stored); return b; },
      maybeSingle: async () => answer(true), single: async () => answer(true),
      then: (ok: any, no: any) => Promise.resolve(answer(false)).then(ok, no),
    };
    for (const chained of ["select", "order", "range", "not", "lt", "lte", "gte", "ilike", "contains", "overlaps", "abortSignal", "returns"]) b[chained] = () => b;
    return b;
  };
  return {
    from, rpc: async () => ({ data: [], error: null }),
    auth: { getUser: async (token: string) => ({ data: { user: { id: token === "author" ? AUTHOR : READER } }, error: null }) },
  };
}

function use(gems: Row[], over: Record<string, Row[]> = {}, unreadable: string[] = []): any {
  world = {
    unreadable: new Set(unreadable), reads: [],
    tables: {
      feature_flags: [{ flag: "media_request_a_view_enabled", enabled: true }],
      profiles: [author, { ...author, id: READER, handle: "reader", username: "reader", location_country: "VN", date_of_birth: "1990-01-01" }],
      places: NAMES.map(placeRow), posts: NAMES.map((n) => postRow(n)), hidden_gems: gems, blocks: [],
      passport_postcards: NAMES.map((n, i) => ({ id: id(300 + i), post_id: postOf(n), user_id: AUTHOR, status: "active", deleted_at: null, created_at: "2026-12-01T00:00:00.000Z" })),
      ...over,
    },
  };
  _resetRateLimit();
  const c = client(world);
  _setTestClient(c, true);
  _setTestServiceClient(c);
  return c;
}

let base = "";
let server: http.Server;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {} }; next(); });
  app.use(postsRouter); app.use(mediaViewRequestRouter); app.use(mediaFeedRouter); app.use(memoriesRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  _setTestClient(null as any, false);
  _setTestServiceClient(null);
  await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
});

async function call(path: string, who = "reader", body?: unknown): Promise<{ status: number; headers: Row; text: string }> {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, headers: Object.fromEntries([...res.headers].filter(([k]) => k !== "date")), text: await res.text() };
}

const viewer = (viewerId: string) => ({ viewerId, followedCreatorIds: new Set([AUTHOR]), viewerTripIds: new Set<string>(), intentMediaIds: new Set<string>() }) as any;
const wallViewer = { followedCreatorIds: new Set([AUTHOR]), followGraphKnown: true, mutualFollowedAuthorIds: new Set<string>(), upcomingTripCities: [], currentCity: null, preferredCities: [], interests: [] } as any;

/** Every reader answers, for the post at each place, whether this person is told the place, and with what text. */
const READERS: Record<string, (c: any, key: string, who: "reader" | "author") => Promise<{ named: boolean; text: string }>> = {
  "GET /posts/:id": async (_c, key, who) => {
    const a = await call(`/posts/${postOf(key)}`, who);
    assert.equal(a.status, 200, a.text);
    return { named: a.text.includes(nameOf(key)), text: a.text };
  },
  "GET /media/:id": async (_c, key, who) => {
    const a = await call(`/media/${postOf(key)}`, who);
    assert.equal(a.status, 200, a.text);
    return { named: a.text.includes(nameOf(key)), text: a.text };
  },
  "the media projections": async (c, key, who) => {
    const [item] = await projectCandidatesProtected(c, viewer(who === "author" ? AUTHOR : READER), [postRow(key)] as any, Date.parse("2026-12-02T00:00:00Z"));
    assert.ok(item, "vacuity guard: the post is projected");
    const text = JSON.stringify(item);
    assert.equal(text.includes(PLACES[key]!.id), text.includes(nameOf(key)), "the place's id goes with its name");
    return { named: text.includes(nameOf(key)), text };
  },
  "a Wall post": async (c, key, who) => {
    const { candidates, placeByObject } = await loadCandidates(c, "following", wallViewer, { discoveryEnabled: false, viewerId: who === "author" ? AUTHOR : READER });
    const place = candidates.find((x) => x.canonicalObjectId === postOf(key))!.place!;
    assert.equal(place.name, nameOf(key), "vacuity guard: the ref is there, and marked or not");
    const named = !postPlaceMarkedWithheldFrom(place, who === "author" ? AUTHOR : READER);
    assert.equal(!postPlaceMarkedWithheldFrom(placeByObject.get(postOf(key)), who === "author" ? AUTHOR : READER), named, "the Live strip's ref says the same");
    return { named, text: JSON.stringify([candidates, [...placeByObject]]) };
  },
  "a Wall postcard": async (c, key, who) => {
    const { candidates, placeByObject } = await loadPostcardCandidates(c, "following", { followedCreatorIds: new Set([AUTHOR]), viewerId: who === "author" ? AUTHOR : READER } as any);
    const place = candidates.find((x) => x.canonicalObjectId === postOf(key))!.place!;
    assert.equal(place.name, nameOf(key), "vacuity guard");
    const named = !postPlaceMarkedWithheldFrom(place, who === "author" ? AUTHOR : READER);
    assert.equal(!postPlaceMarkedWithheldFrom(placeByObject.get(postOf(key)), who === "author" ? AUTHOR : READER), named);
    return { named, text: JSON.stringify([candidates, [...placeByObject]]) };
  },
  "a shared moment on the Wall": async (c, key, who) => {
    const me = who === "author" ? AUTHOR : READER;
    world.tables.shared_moment_memberships = NAMES.map((n) => momentOf(n, me));
    world.tables.feature_flags!.push(...["shared_moments_enabled", "external_places_enabled", "live_places_enabled", "place_days_enabled"].map((flag) => ({ flag, enabled: true })));
    const { candidates, placeByObject } = await loadSharedMomentCandidates(c, me);
    const moment = momentOf(key, me).moment_id;
    const place = candidates.find((x) => x.canonicalObjectId === moment)!.place!;
    assert.equal(place.name, nameOf(key), "vacuity guard");
    const named = !postPlaceMarkedWithheldFrom(place, me);
    assert.equal(!postPlaceMarkedWithheldFrom(placeByObject.get(moment), me), named);
    return { named, text: JSON.stringify([candidates, [...placeByObject]]) };
  },
  "a memory": async (_c, key, who) => {
    world.tables.memories = [memoryRow(key)];
    const answers = [];
    for (const path of [`/memories/${memoryRow(key).id}`, "/memories", `/users/${AUTHOR}/memories`]) {
      const a = await call(path, who);
      assert.equal(a.status, 200, `${path} ${a.text}`);
      assert.ok(a.text.includes(memoryRow(key).id), `vacuity guard: ${path}`);
      answers.push(a.text);
    }
    const named = answers.map((text) => text.includes(PLACES[key]!.id));
    assert.deepEqual(named, named.map(() => named[0]), "every door says the same");
    return { named: named[0]!, text: answers.join() };
  },
};

const told = async (reader: string, gems: Row[], who: "reader" | "author" = "reader", unreadable: string[] = []) => {
  const out: Row = {};
  for (const key of NAMES) {
    const { named, text } = await READERS[reader]!(use(gems, {}, unreadable), key, who);
    out[key] = named;
    for (const p of Object.values(PLACES)) if (p.latitude != null) {
      assert.ok(!text.includes(String(p.latitude)) && !text.includes(String(p.longitude)), `${reader}: a registered position is in the answer`);
    }
  }
  return out;
};

for (const reader of Object.keys(READERS)) {
  describe(reader, () => {
    it("CONTROL: without a gem, or with a public one, every place is named", async () => {
      const all = { gem: true, sameCell: true, nextCell: true, far: true, bare: true };
      assert.deepEqual(await told(reader, []), all);
      assert.deepEqual(await told(reader, [gemRow({ sensitivity_level: "public" })]), all);
    });

    for (const level of ["protected", "approximate", "reveal_after_save", "reveal_after_acceptance"]) {
      it(`${level}: every place round the gem loses its name, not only the gem's own`, async () => {
        assert.deepEqual(await told(reader, [gemRow({ sensitivity_level: level })]), { gem: false, sameCell: false, nextCell: false, far: true, bare: true });
      });
    }

    it("the same when the gem is linked to no place: the link adds nothing", async () => {
      assert.deepEqual(await told(reader, [gemRow({ canonical_place_id: null })]), { gem: false, sameCell: false, nextCell: false, far: true, bare: true });
    });

    it("a place without a position is still decided by its link", async () => {
      assert.deepEqual(await told(reader, [gemRow({ canonical_place_id: PLACES.bare!.id })]), { gem: false, sameCell: false, nextCell: false, far: true, bare: false });
    });

    it("the author still has their own", async () => {
      assert.deepEqual(await told(reader, [gemRow()], "author"), { gem: true, sameCell: true, nextCell: true, far: true, bare: true });
    });

    it("gems that cannot be read withhold every place alike", async () => {
      assert.deepEqual(await told(reader, [gemRow()], "reader", ["hidden_gems"]), { gem: false, sameCell: false, nextCell: false, far: false, bare: false });
    });
  });
}

// ── The batch ───────────────────────────────────────────────────────────────

describe("loadGemPlaceContext", () => {
  const near = async (items: Row[], gems: Row[], places: Row[] = []) => {
    const c = use(gems, { places });
    const ctx = await loadGemPlaceContext(c, items);
    return { ctx, reads: [...world.reads] };
  };

  it("reads once for a page, however many rows it has", async () => {
    const town = (n: number) => Array.from({ length: n }, (_, i) => ({ id: id(1000 + i), latitude: 16.05 + (i % 10) * 0.003, longitude: 108.2 + (i % 7) * 0.003 }));
    const few = town(2), many = town(90);
    const a = await near(few.map((p) => ({ placeId: p.id })), [gemRow()], few);
    const b = await near(many.map((p) => ({ placeId: p.id })), [gemRow()], many);
    assert.deepEqual(a.reads, ["places", "hidden_gems", "hidden_gems"]);
    assert.deepEqual(b.reads, a.reads);
    assert.equal(b.ctx.places.size, 90);
  });

  it("reads nothing for a page without places or positions", async () => {
    const { ctx, reads } = await near([{ placeId: null }, { lat: 16, lng: null }], [gemRow()]);
    assert.deepEqual([ctx.gems, reads], [[], []]);
  });

  it("finds exactly the gems the cells find, on every latitude, across the date line and at the poles", async () => {
    let seed = 20261223;
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const at = [[16.06, 108.21], [-33.86, 151.21], [0, 0], [-16.8, 179.995], [-16.8, -179.995], [52.52, 180], [70.01, -180], [84.3, 12], [89.985, 100], [-89.99, -40]] as const;
    let found = 0;
    for (const [lat, lng] of at) {
      const width = 0.02 / Math.max(0.0004, Math.cos((lat * Math.PI) / 180));
      const gems = Array.from({ length: 120 }, (_, i) => {
        const p = { latitude: Math.max(-90, Math.min(90, lat + (next() - 0.5) * 0.14)), longitude: ((((lng + (next() - 0.5) * 7 * width + 180) % 360) + 360) % 360) - 180 };
        return gemRow({ id: id(5000 + i), canonical_place_id: null, ...(i % 2 ? p : { latitude: null, longitude: null, approx_latitude: p.latitude, approx_longitude: p.longitude, sensitivity_level: "approximate" }) });
      });
      const { ctx } = await near([{ lat, lng }], gems);
      const key = (g: RestrictiveGem) => `${g.latitude}|${g.longitude}|${g.approx_latitude}|${g.approx_longitude}`;
      const read = new Set(ctx.gems.map(key));
      for (const g of gems) if (gemCeilingForItem([g as RestrictiveGem], { lat, lng }) !== null) {
        found += 1;
        assert.ok(read.has(key(g as RestrictiveGem)), `${lat},${lng}: a gem near this point was not read: ${key(g as RestrictiveGem)}`);
      }
    }
    assert.ok(found > 150, `vacuity guard: ${found}`);
  });

  it("an unreadable place read is an error, never a page without gems", async () => {
    await assert.rejects(loadGemPlaceContext(use([gemRow()], {}, ["places"]), [{ placeId: PLACES.gem!.id }]), /places unreadable/);
    const isNear = await gemPlaceTest(use([], {}, ["places"]), [PLACES.far!.id]);
    assert.equal(isNear(PLACES.far!.id), true);
  });

  it("a gem without any point is known by its link alone", async () => {
    const { ctx } = await near([{ placeId: PLACES.far!.id }], [gemRow({ canonical_place_id: PLACES.far!.id, latitude: null, longitude: null })], [placeRow("far")]);
    assert.equal(gemCeilingAtPlace(ctx, { placeId: PLACES.far!.id }), "city");
  });
});

// ── Asking about one place ──────────────────────────────────────────────────

describe("asking about a place, one after the other", () => {
  const ask = (key: string, over: Row = {}) => call("/v1/media/view-requests", "reader", { subjectId: PLACES[key]!.id, claimFamily: "crowd.level", question: "Is it busy?", city: "Da Nang", ...over });
  /** The id of a request follows from its place, which the caller names; everything else has to be the same. */
  const withoutItsId = (a: Awaited<ReturnType<typeof ask>>) => ({ ...a, headers: { ...a.headers, etag: undefined }, text: a.text.replace(/"requestId":"[0-9a-f-]{36}"/, '"requestId":"its id"') });
  const optins = { media_view_request_optins: [{ contributor_id: AUTHOR, opted_in: true, eligible: true, city: "Da Nang" }] };

  it("a view request near a gem is answered as any other, twice, with the same reads; and is given to nobody", async () => {
    const run = async (key: string, over: Row = {}) => {
      use([gemRow()], optins);
      const answers = [await ask(key, over), await ask(key, over), await ask(key, { ...over, question: "Is it raining?" })].map(withoutItsId);
      return { answers, reads: [...world.reads], tasks: world.tables.intel_mission_candidates!, ledger: world.tables.media_view_requests! };
    };
    const far = await run("far");
    assert.deepEqual(far.answers.map((a) => a.status), [201, 201, 409]);
    assert.equal(far.answers[1]!.text, far.answers[0]!.text, "the same again is answered as the first one");
    assert.equal(JSON.parse(far.answers[0]!.text).recipientCount, 1);
    assert.deepEqual([far.tasks.length, far.tasks[0]!.status, far.ledger[0]!.recipient_count], [1, "candidate", 1]);
    for (const [key, over] of [["gem", {}], ["nextCell", {}], ["gem", { city: "Hoi An" }], ["far", { lat: PLACES.gem!.latitude, lng: PLACES.gem!.longitude }]] as Array<[string, Row]>) {
      const plain = over.city ? await run("far", over) : far;
      const held = await run(key, over);
      assert.deepEqual(held.answers, plain.answers, `${key} ${JSON.stringify(over)}: status, headers and body`);
      assert.deepEqual(held.reads, plain.reads, "and the same reads and writes");
      assert.deepEqual([held.tasks.length, held.tasks[0]!.status, held.ledger[0]!.recipient_count], [1, "aborted", 0], "a task that nobody is given");
    }
  });

  it("the limit for one person falls at the same request", async () => {
    const until = async (key: string) => {
      use([gemRow()], optins);
      const seen: number[] = [];
      for (let i = 0; i < 40; i += 1) seen.push((await ask(key, { claimFamily: `family.${i}` })).status);
      return seen;
    };
    const far = await until("far");
    assert.ok(far.includes(201) && far.includes(429), "vacuity guard");
    assert.deepEqual(await until("gem"), far);
  });

  it("visual-coverage: every place round the gem is one nobody has observed, whatever city is asked with it", async () => {
    const observed = NAMES.map((n) => ({ subject_id: PLACES[n]!.id, claim_type: "crowd.level", capture_surface: "moment", observed_at: "2026-01-01T00:00:00.000Z" }));
    for (const query of ["", "?city=Hoi%20An", "?city=Da%20Nang"]) {
      const none: Row = {};
      for (const key of NAMES) {
        use([gemRow()], { intel_observations: observed });
        const a = await call(`/v1/media/places/${PLACES[key]!.id}/visual-coverage${query}`);
        assert.equal(a.status, 200, a.text);
        none[key] = JSON.parse(a.text).coverage.noCoverage;
      }
      assert.deepEqual(none, { gem: true, sameCell: true, nextCell: true, far: false, bare: false });
    }
  });
});

// ── A memory's own position ───────────────────────────────────────────────────

describe("a memory near a gem", () => {
  const AT = { location_lat: PLACES.sameCell!.latitude, location_lng: PLACES.sameCell!.longitude };
  const REGISTRY = id(700);
  const read = async (memory: Row, gems: Row[], over: Record<string, Row[]> = {}, unreadable: string[] = [], who: "reader" | "author" = "reader") => {
    use(gems, { memories: [memory], ...over }, unreadable);
    const a = await call(`/memories/${memory.id}`, who);
    assert.equal(a.status, 200, a.text);
    return JSON.parse(a.text).memory ?? JSON.parse(a.text);
  };

  it("keeps its exact position from others whatever city its author wrote, or none", async () => {
    for (const location_city of ["Hoi An", null, "Da Nang"]) {
      const memory = memoryRow("far", { ...AT, place_id: null, location_city });
      const seen = await read(memory, [gemRow()]);
      assert.notEqual(seen.locationLat, AT.location_lat, String(location_city));
      assert.notEqual(seen.locationLng, AT.location_lng, String(location_city));
      assert.equal((await read(memory, [gemRow()], {}, [], "author")).locationLat, AT.location_lat, "its author has it");
      assert.equal((await read(memory, [])).locationLat, AT.location_lat, "CONTROL: without a gem");
    }
  });

  it("that names a location of the registry is asked where that is; a whole city is not a place", async () => {
    const memory = memoryRow("far", { place_id: null, canonical_location_id: REGISTRY });
    const location = (over: Row = {}) => ({ canonical_locations: [{ id: REGISTRY, kind: "place", lat: PLACES.sameCell!.latitude, lng: PLACES.sameCell!.longitude, ...over }] });
    assert.equal((await read(memory, [gemRow()], location())).canonicalLocationId, null);
    assert.equal((await read(memory, [gemRow()], location({ kind: "city" }))).canonicalLocationId, REGISTRY);
    assert.equal((await read(memory, [gemRow()], location({ lat: PLACES.far!.latitude }))).canonicalLocationId, REGISTRY);
    assert.equal((await read(memory, [], location())).canonicalLocationId, REGISTRY, "CONTROL: without a gem");
    assert.equal((await read(memory, [], location(), ["canonical_locations"])).canonicalLocationId, null, "an unreadable registry");
  });
});

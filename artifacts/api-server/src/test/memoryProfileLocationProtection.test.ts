/**
 * The profile listing of Memories, and the location protection three of its
 * four sibling reads perform.
 *
 * Highlights/Memories Development Architecture Spec v1
 *   §10  "Publishing location must never exceed the owner's selected precision."
 *   §23  `canSeeExactLocation(userId, memoryId)` — a per-viewer predicate, not a
 *        per-handler habit.
 *   §25  hard invariant: "Public location precision cannot exceed owner policy."
 *   §28.7 "Never allow public location precision above the owner's publication
 *        policy."
 *
 * WHAT WAS WRONG, AND IT IS LIVE RATHER THAN LATENT
 * ------------------------------------------------
 * `routes/memories.ts` has four reads that serve a Memory's coordinates:
 *
 *     GET /memories            protectMemoryRow  ✔
 *     GET /memories/:id        protectMemoryRow  ✔
 *     GET /trips/:tripId/memory protectMemoryRow ✔
 *     GET /users/:userId/memories               ✘   <- this one
 *
 * The fourth went straight to `enrichMemories`, which serializes the raw row.
 * `protectMemoryRow` clamps to the STRICTER of two independent ceilings, and
 * they do not share a blocker:
 *
 *   - the owner's §10 `location_precision` rung is behind
 *     `memory_location_precision_enabled`, because migration 2338 is unapplied;
 *   - the HIDDEN-GEM ceiling is behind nothing. `public.hidden_gems` is a
 *     DEPLOYED table (it is in src/test/generated/liveColumns.json with
 *     `sensitivity_level`, `status`, `latitude`, `longitude`), and
 *     `gemCeilingForItem` clamps a coordinate sitting on a protected gem to
 *     `city` on every other Memory read in the file.
 *
 * So a Memory whose coordinates sit on a protected gem was served COARSE from
 * the discovery feed and EXACT from the owner's profile — the same row, the same
 * viewer, two different disclosures, decided by which handler was reached.
 *
 * The controls below are what make the red mean something: the feed is asserted
 * on the SAME fixture in the same test, so a fixture that failed to trigger a
 * gem ceiling at all would fail the control rather than pass the subject.
 *
 * Run: node --import tsx/esm --test src/test/memoryProfileLocationProtection.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import memoriesRouter from "../routes/memories.js"; import { orPredicate } from "./helpers/postgrestOrFilter.js"; // census-telegraph T220: a real `.or()` (the shared block readers narrow inside one)

const OWNER  = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VIEWER = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const M_ON_GEM = "11111111-1111-1111-1111-111111111111";

/** The exact stored coordinate. A protected gem sits on it. */
const EXACT_LAT = 40.0;
const EXACT_LNG = 10.0;
const CITY = "Lisbon";

interface Row { [k: string]: any }

function memory(over: Row = {}): Row {
  return {
    id: M_ON_GEM, owner_id: OWNER, title: "t", caption: null,
    visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
    trip_id: null, event_id: null, place_id: null,
    location_city: CITY, location_country: "Portugal",
    location_lat: EXACT_LAT, location_lng: EXACT_LNG, canonical_location_id: null,
    starts_at: null, ends_at: null, state: "published",
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

/** A live, restrictive gem on the Memory's coordinates. Ceiling: `city`. */
function protectedGem(over: Row = {}): Row {
  return {
    canonical_place_id: null,
    sensitivity_level: "protected",
    status: "active",
    city: CITY,
    latitude: EXACT_LAT,
    longitude: EXACT_LNG,
    approx_latitude: null,
    approx_longitude: null,
    ...over,
  };
}

interface State {
  memories: Row[];
  hidden_gems: Row[];
  blocks: Row[];
  feature_flags: Row[];
  profiles: Row[];
  errorTables: Set<string>;
  user_follows?: Row[];
  trips?: Row[];
  trip_members?: Row[];
  reads?: string[];
}

function baseState(over: Partial<State> = {}): State {
  return {
    memories: [memory()],
    hidden_gems: [protectedGem()],
    blocks: [],
    feature_flags: [],
    profiles: [
      { id: OWNER,  account_status: "active", name: "Owner",  handle: "owner",  avatar_url: null },
      { id: VIEWER, account_status: "active", name: "Viewer", handle: "viewer", avatar_url: null },
    ],
    errorTables: new Set<string>(),
    ...over,
  };
}

function makeClient(state: State) {
  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    const order: { key: string; asc: boolean }[] = [];
    let limitN: number | null = null;
    let countMode = false;

    const builder: any = {
      select(_c?: string, opts?: any) { if (opts?.count === "exact" && opts?.head) countMode = true; return builder; },
      update() { return builder; },
      insert() { return builder; },
      upsert() { return builder; },
      delete() { return builder; },
      eq(c: string, v: any) { filters.push((r) => r[c] === v); return builder; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return builder; },
      in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return builder; }, or(expr: string) { filters.push(orPredicate(expr)); return builder; },
      lt(c: string, v: any) { filters.push((r) => r[c] < v); return builder; },
      gt(c: string, v: any) { filters.push((r) => r[c] > v); return builder; },
      is(c: string, v: any) { filters.push((r) => r[c] === v); return builder; },
      not(c: string, op: string, v: any) {
        if (op === "cs") {
          const wanted = String(v).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
          filters.push((r) => !wanted.some((w) => (r[c] ?? []).includes(w)));
        } else if (op === "in") {
          const list = String(v).replace(/^\(|\)$/g, "").split(",")
            .map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
          filters.push((r) => !list.includes(r[c]));
        } else {
          filters.push((r) => r[c] !== v);
        }
        return builder;
      },
      order(c: string, o?: any) { order.push({ key: c, asc: o?.ascending !== false }); return builder; },
      limit(n: number) { limitN = n; return builder; },
      maybeSingle() { return resolve(true); },
      single() { return resolve(true); },
      then(onF: any, onR: any) { return resolve(false).then(onF, onR); },
    };

    function matched(): Row[] {
      let out = ((state as any)[table] ?? []).filter((r: Row) => filters.every((f) => f(r)));
      if (order.length) out.sort((a: Row, b: Row) => {
        for (const { key, asc } of order) {
          const cmp = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
          if (cmp) return asc ? cmp : -cmp;
        }
        return 0;
      });
      if (limitN != null) out = out.slice(0, limitN);
      return out;
    }

    async function resolve(single: boolean) {
      state.reads?.push(table);
      if (state.errorTables.has(table)) {
        return { data: null, error: { message: `${table} lookup failed` }, count: null };
      }
      const rows = matched();
      if (countMode) return { data: null, error: null, count: rows.length };
      return { data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length };
    }

    return builder;
  }

  return {
    from,
    async rpc(fn: string) { return { data: null, error: { message: `unknown rpc ${fn}` } }; },
    auth: {
      getUser: async (tok: string) => {
        const map: Record<string, string> = { "owner-tok": OWNER, "viewer-tok": VIEWER };
        const id = map[tok];
        if (!id) return { data: { user: null }, error: { message: "invalid" } };
        return { data: { user: { id } }, error: null };
      },
    },
  };
}

async function startApp(state: State) {
  _setTestClient(makeClient(state) as any, true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", memoriesRouter);
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve, reject) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((res, rej) => { srv.closeAllConnections(); srv.close((e) => (e ? rej(e) : res())); }),
      });
    });
    srv.on("error", reject);
  });
}

async function get(base: string, path: string, tok?: string) {
  const hdrs: Record<string, string> = { connection: "close" };
  if (tok) hdrs["Authorization"] = `Bearer ${tok}`;
  const res = await fetch(`${base}${path}`, { headers: hdrs });
  const body: unknown = await res.json();
  assert.ok(body && typeof body === "object");
  if (res.ok) {
    assert.ok("memories" in body && Array.isArray(body.memories));
    if ("nextCursor" in body) assert.ok(body.nextCursor === null || typeof body.nextCursor === "string");
  } else {
    assert.ok(!("memories" in body) && !("nextCursor" in body));
  }
  return { status: res.status, headers: res.headers, body: body as { memories: Row[]; nextCursor?: string | null } };
}

const firstOf = (b: any): any => (b?.memories ?? [])[0] ?? null;

describe("GET /users/:userId/memories — the Hidden-Gem ceiling three sibling reads apply", () => {
  it("does not serve the exact coordinate of a Memory sitting on a protected gem", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/users/${OWNER}/memories`, "viewer-tok");
      assert.equal(status, 200);
      const m = firstOf(body);
      assert.ok(m, "the public memory is readable by this viewer — the ladder is not what is under test");
      assert.notEqual(
        m.locationLat, EXACT_LAT,
        "the profile listing served the EXACT latitude of a Memory on a protected Hidden Gem",
      );
      assert.notEqual(m.locationLng, EXACT_LNG, "same for longitude");
      // `city` survives a `city` ceiling — what must not survive is the point.
      assert.equal(m.locationCity, CITY);
    } finally { await app.close(); }
  });

  it("agrees, coordinate for coordinate, with the discovery feed on the same row", async () => {
    // The control that makes the subject meaningful: if the fixture triggered no
    // gem ceiling at all, the feed would serve the exact coordinate too and this
    // assertion would hold vacuously — so it is paired with the feed's own
    // coarsening assertion below.
    const app = await startApp(baseState());
    try {
      const feed = firstOf((await get(app.baseUrl, "/api/memories", "viewer-tok")).body);
      const profile = firstOf((await get(app.baseUrl, `/api/users/${OWNER}/memories`, "viewer-tok")).body);
      assert.ok(feed && profile);
      assert.notEqual(feed.locationLat, EXACT_LAT, "CONTROL: the feed must be coarsening this fixture");
      assert.equal(
        profile.locationLat, feed.locationLat,
        "two reads of one row disclosed two different latitudes to one viewer",
      );
      assert.equal(profile.locationLng, feed.locationLng, "same for longitude");
    } finally { await app.close(); }
  });

  it("still serves the owner their own exact coordinate", async () => {
    const app = await startApp(baseState());
    try {
      const m = firstOf((await get(app.baseUrl, `/api/users/${OWNER}/memories`, "owner-tok")).body);
      assert.ok(m);
      assert.equal(m.locationLat, EXACT_LAT, "the owner bypass must survive the fix");
      assert.equal(m.locationLng, EXACT_LNG);
    } finally { await app.close(); }
  });

  it("fails CLOSED when hidden_gems cannot be read", async () => {
    // `loadMemoryGemContext` catches the throw and records `determined: false`,
    // which clamps to UNDETERMINED_GEM_CEILING. A listing that skipped
    // protectMemoryRow never consulted the flag at all.
    const state = baseState({ hidden_gems: [] });
    state.errorTables.add("hidden_gems");
    const app = await startApp(state);
    try {
      const m = firstOf((await get(app.baseUrl, `/api/users/${OWNER}/memories`, "viewer-tok")).body);
      assert.ok(m);
      assert.notEqual(
        m.locationLat, EXACT_LAT,
        "an unreadable gem table must withhold the exact point, not serve it",
      );
    } finally { await app.close(); }
  });

  it("leaves a Memory with no gem over it unchanged", async () => {
    // The fix must not become a blanket coarsener: with no restrictive gem and
    // the precision flag off, `protectMemoryRow` is a no-op by construction and
    // the row must be served exactly as it was before.
    const app = await startApp(baseState({ hidden_gems: [] }));
    try {
      const m = firstOf((await get(app.baseUrl, `/api/users/${OWNER}/memories`, "viewer-tok")).body);
      assert.ok(m);
      assert.equal(m.locationLat, EXACT_LAT, "no gem, flag off ⇒ no constraint ⇒ unchanged");
      assert.equal(m.locationLng, EXACT_LNG);
    } finally { await app.close(); }
  });
});

describe("Memory profile paging and visibility", () => {
  const id = (i: number) => "22222222-2222-4222-8222-" + String(i).padStart(12, "0");
  const tied = (i: number, extra: Row = {}) => memory({ id: id(i), created_at: "2026-01-01T00:00:00.123456+00:00", ...extra });
  const path = (limit: number, cursor?: string) =>
    `/api/users/${OWNER}/memories?limit=${limit}` + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const friends = () => [
    { follower_id: OWNER, following_id: VIEWER },
    { follower_id: VIEWER, following_id: OWNER },
  ];

  it("forbids storing an authenticated page or reusing it for another viewer", async () => {
    const app = await startApp(baseState());
    try {
      for (const token of ["owner-tok", "viewer-tok", undefined]) {
        const page = await get(app.baseUrl, path(5), token);
        assert.equal(page.status, token ? 200 : 401);
        assert.equal(page.headers.get("Cache-Control"), "private, no-store");
        assert.match(page.headers.get("Vary") ?? "", /\bAuthorization\b/i);
      }
    } finally { await app.close(); }
  });

  it("serves every authorized tied row once and never puts an excluded row in the cursor", async () => {
    const memories = Array.from({ length: 73 }, (_, i) => tied(i, i % 5 === 0
      ? { hidden_user_ids: [VIEWER] } : i % 5 === 1 ? { visibility: "custom", allowed_user_ids: [] } : {}));
    const app = await startApp(baseState({ memories }));
    try {
      const visible = memories.filter((_, i) => i % 5 > 1).map(r => r.id).sort().reverse();
      const received: string[] = [];
      let cursor: string | undefined;
      for (let step = 0; step < 10; step++) {
        const page = await get(app.baseUrl, path(9, cursor), "viewer-tok");
        assert.equal(page.status, 200);
        assert.ok(page.body.memories.length <= 9);
        for (const entry of page.body.memories) {
          assert.notEqual(entry.locationLat, EXACT_LAT);
          assert.equal(entry.allowedUserIds, undefined);
          received.push(entry.id);
        }
        cursor = page.body.nextCursor ?? undefined;
        if (!cursor) break;
        for (const excluded of memories.filter((_, i) => i % 5 < 2)) assert.ok(!cursor.includes(excluded.id));
      }
      assert.deepEqual(received, visible);
    } finally { await app.close(); }
  });

  it("reaches older public rows beyond a full first batch of ineligible rows", async () => {
    const memories = Array.from({ length: 65 }, (_, i) => tied(i, i >= 3
      ? { visibility: "custom", allowed_user_ids: [] } : {})).reverse();
    const app = await startApp(baseState({ memories }));
    try {
      const page = await get(app.baseUrl, path(5), "viewer-tok");
      assert.equal(page.status, 200);
      assert.deepEqual(page.body.memories.map((row: Row) => row.id), [id(2), id(1), id(0)]);
      assert.equal(page.body.nextCursor, null);
    } finally { await app.close(); }
  });

  it("reads each follow direction once per page, checks every hide and rereads after withdrawal", async () => {
    const state = baseState({ reads: [], user_follows: friends(), memories: Array.from({ length: 42 }, (_, i) =>
      tied(i, { visibility: "friends_only", hidden_user_ids: i === 35 ? [VIEWER] : [] })) });
    const app = await startApp(state);
    try {
      const first = await get(app.baseUrl, path(30), "viewer-tok");
      assert.equal(first.status, 200);
      const follows = state.reads!.filter(t => t === "user_follows").length;
      console.log("Memory profile, 30 friends-only albums, follow reads", follows);
      assert.equal(follows, 2);
      assert.equal(first.body.memories.length, 30);
      assert.ok(!first.body.memories.some((m: Row) => m.id === id(35)));
      assert.ok(first.body.nextCursor);
      state.user_follows = [];
      const changed = await get(app.baseUrl, path(30, first.body.nextCursor), "viewer-tok");
      assert.equal(changed.status, 409);
      const fresh = await get(app.baseUrl, path(30), "viewer-tok");
      assert.deepEqual(fresh.body.memories, []);
    } finally { await app.close(); }
  });

  it("keeps trip audiences separate even when the same owner shares multiple albums", async () => {
    const crew = (i: number, trip: number) => tied(i, { visibility: "trip_crew", trip_id: id(trip) });
    const state = baseState({ memories: [crew(9, 1), crew(8, 2), crew(7, 1), crew(6, 2)],
      reads: [], trips: [1, 2].map(n => ({ id: id(n), owner_id: OWNER })),
      trip_members: [1, 2].map(n => ({ trip_id: id(n), user_id: VIEWER, role: "member", status: n === 1 ? "accepted" : "removed" })) });
    const app = await startApp(state);
    try {
      const page = await get(app.baseUrl, path(5), "viewer-tok");
      assert.equal(page.status, 200);
      assert.deepEqual(page.body.memories.map((m: Row) => m.id), [id(9), id(7)]);
      assert.equal(state.reads!.filter(t => t === "trip_members").length, 2);
    } finally { await app.close(); }
  });

  it("allows the owner to page private drafts and rejects a deleted boundary", async () => {
    const state = baseState({ memories: [1, 2, 3].map(i => tied(i, { state: "draft", visibility: "only_me" })) });
    const app = await startApp(state);
    try {
      const page = await get(app.baseUrl, path(1), "owner-tok");
      assert.equal(page.status, 200);
      assert.equal(firstOf(page.body).id, id(3));
      const second = await get(app.baseUrl, path(1, page.body.nextCursor ?? undefined), "owner-tok");
      assert.equal(firstOf(second.body).id, id(2));
      state.memories[2]!.state = "deleted";
      const stale = await get(app.baseUrl, path(1, page.body.nextCursor ?? undefined), "owner-tok");
      assert.equal(stale.status, 409);
      assert.equal(stale.body.memories, undefined);
    } finally { await app.close(); }
  });

  it("withholds friends-only rows when the follow read fails without hiding public rows", async () => {
    const state = baseState({ memories: [tied(1), tied(2, { visibility: "friends_only" })],
      user_follows: friends(), errorTables: new Set(["user_follows"]) });
    const app = await startApp(state);
    try {
      const page = await get(app.baseUrl, path(10), "viewer-tok");
      assert.equal(page.status, 200);
      assert.deepEqual(page.body.memories.map((m: Row) => m.id), [id(1)]);
    } finally { await app.close(); }
  });

  it("stops at the scan budget without leaking the last denied cursor or claiming completion", async () => {
    const state = baseState({ reads: [], memories: Array.from({ length: 501 }, (_, i) =>
      tied(i, { hidden_user_ids: i === 0 ? [] : [VIEWER] })) });
    const app = await startApp(state);
    try {
      const page = await get(app.baseUrl, path(5), "viewer-tok");
      assert.equal(page.status, 503);
      assert.equal(page.body.nextCursor, undefined);
      assert.equal(page.body.memories, undefined);
      assert.ok(!JSON.stringify(page.body).includes(id(1)));
      assert.equal(state.reads!.filter(t => t === "memories").length, 17);
    } finally { await app.close(); }
  });

  it("accepts a legacy timestamp and refuses a malformed composite continuation", async () => {
    const app = await startApp(baseState({ memories: [tied(1), tied(2, {created_at: "2025-01-01T00:00:00.000Z"})] }));
    try {
      const result = await get(app.baseUrl, path(1, "2025-12-01T00:00:00.000Z"), "viewer-tok");
      assert.equal(result.status, 200);
      assert.equal(firstOf(result.body).id, id(2));
      assert.equal((await get(app.baseUrl, path(1, "profile:invalid|not-a-uuid"), "viewer-tok")).status, 400);
    } finally { await app.close(); }
  });
});

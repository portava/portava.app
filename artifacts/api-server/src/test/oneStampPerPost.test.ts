/**
 * One stamp per post (owner decision, 2027-01-02): a stamp in Watch and a stamp
 * on the post's own page are the same stamp.
 *
 * The database here keeps its rows, refuses a duplicate as the unique index
 * does, and applies every filter; an unknown one throws. So each test asserts
 * what is stored and what the other pages then say, not only the answer.
 *
 * Run: node --import tsx/esm --test src/test/oneStampPerPost.test.ts
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";

type Row = Record<string, any>;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uid(1), BOB = uid(2), CARA = uid(3), DAN = uid(4);
const POST = uid(101), OWN = uid(102), OWN_PRIVATE = uid(103), BLOCKED = uid(104), GEM = uid(201), EVENT = uid(301);

let tables: Record<string, Row[]>;
let failing: string | null = null;
let failOwn = false;
let nextId = 0;

function from(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let op: "select" | "upsert" | "insert" | "delete" | "update" = "select";
  let payload: any = null, head = false, counted = false, max = Infinity, sort: { c: string; up: boolean } | null = null, own = false;
  const rows = () => (tables[table] ??= []);
  const run = () => {
    if (failing === table || (failOwn && own && table === "content_stamps")) return { data: null, count: null, error: { message: `${table} unreadable` } };
    const hit = rows().filter((r) => tests.every((t) => t(r)));
    if (op === "delete") { tables[table] = rows().filter((r) => !hit.includes(r)); return { data: null, error: null }; }
    if (op === "update") { for (const r of hit) Object.assign(r, payload); return { data: null, error: null }; }
    if (op === "insert" || op === "upsert") {
      for (const p of Array.isArray(payload) ? payload : [payload]) {
        const twin = table === "content_stamps" && rows().find((r) => r.user_id === p.user_id && r.entity_type === p.entity_type && r.entity_id === p.entity_id);
        if (!twin) rows().push({ id: uid(9000 + ++nextId), created_at: new Date(Date.UTC(2027, 0, 2, 0, 0, nextId)).toISOString(), ...p });
      }
      return { data: null, error: null };
    }
    const sorted = sort ? [...hit].sort((a, b) => (a[sort!.c] < b[sort!.c] ? -1 : a[sort!.c] > b[sort!.c] ? 1 : 0) * (sort!.up ? 1 : -1)) : hit;
    return { data: head ? null : sorted.slice(0, max), count: counted ? hit.length : null, error: null };
  };
  const q: any = {
    select(_c?: string, o?: { count?: string; head?: boolean }) { counted = o?.count === "exact"; head = !!o?.head; return q; },
    insert(p: any) { op = "insert"; payload = p; return q; },
    upsert(p: any) { op = "upsert"; payload = p; return q; },
    update(p: any) { op = "update"; payload = p; return q; },
    delete() { op = "delete"; return q; },
    eq(c: string, v: any) { if (c === "user_id") own = true; tests.push((r) => r[c] === v); return q; },
    neq(c: string, v: any) { tests.push((r) => r[c] !== v); return q; },
    in(c: string, v: readonly any[]) { tests.push((r) => v.includes(r[c])); return q; },
    is(c: string, v: any) { tests.push((r) => (r[c] ?? null) === v); return q; },
    gt(c: string, v: any) { tests.push((r) => r[c] > v); return q; },
    gte(c: string, v: any) { tests.push((r) => r[c] >= v); return q; },
    lt(c: string, v: any) { tests.push((r) => r[c] < v); return q; },
    lte(c: string, v: any) { tests.push((r) => r[c] <= v); return q; },
    not(c: string, o: string, v: any) { if (o !== "is") throw new Error(`not(${c}.${o}) is not modelled`); tests.push((r) => (r[c] ?? null) !== v); return q; },
    or(expr: string) {
      // and(a.eq.x,b.eq.y),and(…) — the pair reads; anything else is not modelled.
      const pairs = [...expr.matchAll(/and\(([^)]*)\)/g)].map((m) => m[1]!.split(",").map((p) => p.split(".eq.")));
      if (pairs.length === 0) throw new Error(`or(${expr}) is not modelled`);
      tests.push((r) => pairs.some((p) => p.every(([c, v]) => r[c!] === v)));
      return q;
    },
    order(c: string, o?: { ascending?: boolean }) { sort ??= { c, up: o?.ascending !== false }; return q; },
    limit(n: number) { max = n; return q; },
    async maybeSingle() {
      const r: any = run();
      if (r.error) return r;
      if ((r.data ?? []).length > 1) return { data: null, error: { code: "PGRST116", message: "more than one row" } };
      return { data: r.data?.[0] ?? null, error: null };
    },
    then(ok: any, no: any) { return Promise.resolve().then(run).then(ok, no); },
  };
  return q;
}

const client: any = {
  from,
  rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
  auth: { getUser: async (t: string) => ({ data: { user: { id: t } }, error: null }) },
};

const post = (id: string, author: string, more: Row = {}): Row => ({
  id, author_id: author, status: "active", post_status: "published", visibility: "public", trip_id: null, has_video: true,
  content: "x", created_at: "2027-01-01T00:00:00.000Z", profiles: person(author, "author"),
  post_media: [{ id: `${id}-m`, media_type: "video", public_url: "https://x.test/v.mp4", storage_bucket: "post-media", storage_path: "v.mp4",
    thumbnail_url: "https://x.test/t.jpg", processing_status: "ready", moderation_status: "approved", sort_order: 0, duration_seconds: 9, width: 9, height: 16 }], ...more,
});
const person = (id: string, name: string): Row => ({
  id, username: name, handle: name, display_name: null, name: null, avatar_url: null, account_status: "active", is_private: false, verified: false,
});
/** A stamp stored before the two became one. */
const stored = (user: string, type: "post" | "media" | "gem", entity: string, at: number): Row => ({
  id: uid(5000 + at), user_id: user, entity_type: type, entity_id: entity, created_at: new Date(Date.UTC(2026, 5, 1, 0, 0, at)).toISOString(),
});
const kept = (entity: string) => tables.content_stamps!.filter((r) => r.entity_id === entity).map((r) => `${r.user_id === ALICE ? "alice" : "other"}:${r.entity_type}`).sort();

let server: Server, base = "";
const call = async (method: string, path: string, body?: unknown, who = ALICE) => {
  const r = await fetch(`${base}/api${path}`, {
    method, headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json()) as any };
};
/** What the post's own page, Watch (its feed and its single item), the Grid and the state read say of a post's stamps. */
const everywhere = async (id: string, who = ALICE) => {
  const page = await call("GET", `/posts/${id}`, undefined, who);
  const watch = await call("GET", `/media/${id}`, undefined, who);
  const state = await call("GET", `/stamps/state/media/${id}`, undefined, who);
  const feed = await call("GET", "/media/feed?mode=fullscreen&feedType=for_you", undefined, who), grid = await call("GET", "/media/feed?mode=grid", undefined, who);
  const inFeed = feed.body.items?.find((i: Row) => i.id === id), inGrid = grid.body.items?.find((i: Row) => i.id === id);
  assert.ok(inFeed && inGrid, JSON.stringify([feed, grid]).slice(0, 900));
  assert.deepEqual([page.status, watch.status, state.status], [200, 200, 200], JSON.stringify([page.body, watch.body, state.body]).slice(0, 600));
  const item = watch.body.item ?? watch.body;
  return {
    page: [page.body.stampCount, page.body.isStampedByViewer],
    watch: [item.stats.likeCount, item.viewerState.hasLiked],
    state: [state.body.stampCount, state.body.isStamped],
    feed: [inFeed.stats.likeCount, inFeed.viewerState.hasLiked],
    grid: [inGrid.stampCount, inGrid.isStampedByViewer],
  };
};
const same = (n: number, mine: boolean) => ({ page: [n, mine], watch: [n, mine], state: [n, mine], feed: [n, mine], grid: [n, mine] });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
  for (const m of ["contentStamps", "mediaFeed", "posts", "engagement"]) app.use("/api", ((await import(`../routes/${m}.js`)) as any).default);
  _setTestClient(client, true);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => { _setTestClient(null as any, false); await new Promise((r) => server.close(r)); });
beforeEach(() => {
  failing = null; failOwn = false; nextId = 0;
  tables = {
    posts: [post(POST, BOB), post(OWN, ALICE), post(OWN_PRIVATE, ALICE, { visibility: "private" }), post(BLOCKED, DAN)],
    profiles: [person(ALICE, "alice"), person(BOB, "bob"), person(CARA, "cara"), person(DAN, "dan")],
    blocks: [{ blocker_id: DAN, blocked_id: ALICE }],
    hidden_gems: [{ id: GEM, submitted_by: BOB, status: "active", visibility: "public" }],
    events: [{ id: EVENT, host_id: BOB, state: "published", visibility: "public", circle_id: null, trip_id: null }],
    content_stamps: [],
    feature_flags: ["MEDIA_FOR_YOU_ENABLED", "MEDIA_VIEW_MODE_GRID_ENABLED"].map((flag) => ({ flag, enabled: true })),
  };
});

describe("one stamp per post", () => {
  for (const [from, type] of [["Watch", "media"], ["the post's page", "post"]] as const) {
    it(`a stamp given ${from === "Watch" ? "in Watch" : "on " + from} is kept as the post's, and every page shows it`, async () => {
      const r = await call("POST", "/stamps", { entityType: type, entityId: POST });
      assert.deepEqual([r.status, r.body], [200, { stampCount: 1, isStamped: true }]);
      assert.deepEqual(kept(POST), ["alice:post"]);
      assert.deepEqual(await everywhere(POST), same(1, true));
      assert.deepEqual(await everywhere(POST, CARA), same(1, false));
    });
  }

  it("a second stamp, from the other page, is the same stamp", async () => {
    await call("POST", "/stamps", { entityType: "media", entityId: POST });
    const r = await call("POST", "/stamps", { entityType: "post", entityId: POST });
    assert.deepEqual(r.body, { stampCount: 1, isStamped: true });
    assert.deepEqual(kept(POST), ["alice:post"]);
  });

  it("an older Watch stamp is not stamped a second time", async () => {
    tables.content_stamps = [stored(ALICE, "media", POST, 1)];
    const r = await call("POST", "/stamps", { entityType: "post", entityId: POST });
    assert.deepEqual(r.body, { stampCount: 1, isStamped: true });
    assert.deepEqual(kept(POST), ["alice:media"]);
    assert.deepEqual(await everywhere(POST), same(1, true));
  });

  it("who stamped both pages before counts once, beside the others", async () => {
    tables.content_stamps = [stored(ALICE, "media", POST, 1), stored(ALICE, "post", POST, 2), stored(CARA, "media", POST, 3), stored(BOB, "post", POST, 4)];
    assert.deepEqual(await everywhere(POST), same(3, true));
  });

  for (const type of ["media", "post"]) {
    it(`taking it back as '${type}' takes both older rows, and only one's own`, async () => {
      tables.content_stamps = [stored(ALICE, "media", POST, 1), stored(ALICE, "post", POST, 2), stored(CARA, "media", POST, 3)];
      const r = await call("DELETE", `/stamps/${type}/${POST}`);
      assert.deepEqual(r.body, { stampCount: 1, isStamped: false });
      assert.deepEqual(kept(POST), ["other:media"]);
      assert.deepEqual(await everywhere(POST), same(1, false));
    });
  }

  it("the old like routes keep to it too", async () => {
    assert.equal((await call("POST", `/media/${POST}/like`)).body.stampCount, 1);
    assert.equal((await call("POST", `/posts/${POST}/like`)).body.likeCount, 1);
    assert.deepEqual(kept(POST), ["alice:post"]);
    assert.equal((await call("DELETE", `/media/${POST}/like`)).body.stampCount, 0);
    assert.deepEqual(kept(POST), []);
  });

  it("an author may stamp their own post in Watch as on its page, and a private one in neither", async () => {
    for (const path of ["/stamps", `/media/${OWN}/like`]) {
      tables.content_stamps = [];
      assert.equal((await call("POST", path, { entityType: "media", entityId: OWN })).status, 200, path);
      assert.deepEqual(kept(OWN), ["alice:post"], path);
    }
    for (const type of ["media", "post"]) assert.equal((await call("POST", "/stamps", { entityType: type, entityId: OWN_PRIVATE })).status, 403, type);
    assert.equal((await call("POST", `/media/${OWN_PRIVATE}/like`)).status, 403);
    assert.deepEqual(kept(OWN_PRIVATE), []);
  });

  it("a gem stamped from a media page is no post's stamp", async () => {
    const r = await call("POST", "/stamps", { entityType: "media", entityId: GEM });
    assert.deepEqual([r.status, r.body], [200, { stampCount: 1, isStamped: true }]);
    assert.deepEqual(kept(GEM), ["alice:media"]);
    await call("POST", "/stamps", { entityType: "media", entityId: POST });
    assert.deepEqual((await call("GET", "/posts/liked-by-me")).body, { postIds: [POST] });
  });

  it("the posts one has stamped are listed once each, older Watch stamps with them", async () => {
    tables.content_stamps = [stored(ALICE, "media", POST, 1), stored(ALICE, "post", POST, 2), stored(ALICE, "media", OWN, 3), stored(CARA, "post", BLOCKED, 4)];
    assert.deepEqual((await call("GET", "/posts/liked-by-me")).body, { postIds: [OWN, POST] });
  });

  it("who stamped is listed once, at the newest, also across two pages", async () => {
    tables.content_stamps = [stored(CARA, "media", POST, 1), stored(BOB, "media", POST, 2), stored(CARA, "post", POST, 3)];
    const names: string[] = [];
    let cursor = "";
    for (let page = 0; page < 5; page++) {
      const r = await call("GET", `/engagement/likes?targetType=post_like&targetId=${POST}&limit=1${cursor}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      names.push(...r.body.users.map((u: Row) => u.handle));
      if (!r.body.hasMore) break;
      cursor = `&cursor=${encodeURIComponent(r.body.nextCursor)}`;
    }
    assert.deepEqual(names, ["cara", "bob"]);
  });

  it("a page of second stamps only does not end the list", async () => {
    tables.content_stamps = [stored(BOB, "post", POST, 1), stored(CARA, "media", POST, 2), stored(CARA, "post", POST, 3)];
    const second = await call("GET", `/engagement/likes?targetType=post_like&targetId=${POST}&limit=1&cursor=${encodeURIComponent(tables.content_stamps[2]!.created_at)}`);
    assert.deepEqual([second.body.users, second.body.hasMore, second.body.nextCursor], [[], true, tables.content_stamps[1]!.created_at]);
  });

  it("stamps received count a person once per post", async () => {
    const { measureContentStampsReceived } = await import("../services/stamps/ContentStampService.js");
    tables.content_stamps = [stored(ALICE, "media", POST, 1), stored(ALICE, "post", POST, 2), stored(CARA, "media", POST, 3)];
    assert.deepEqual(await measureContentStampsReceived(client, BOB), { count: 2, unavailable: false });
  });

  it("ranking leaves the author's own stamp out of the count; what is shown keeps it", async () => {
    const { countPostStampers } = await import("../lib/postStamps.js");
    tables.content_stamps = [stored(BOB, "post", POST, 1), stored(CARA, "media", POST, 2)];
    const shown = await countPostStampers(client, [POST]), ranked = await countPostStampers(client, [POST], new Map([[POST, BOB]]));
    assert.ok(shown.ok && ranked.ok);
    assert.deepEqual([shown.value.get(POST), ranked.value.get(POST)], [2, 1]);
  });
});

describe("the Grid", () => {
  it("says null, not 0 or 'not stamped', for stamps it could not read, and names the table", async () => {
    failing = "content_stamps";
    const r = await call("GET", "/media/feed?mode=grid");
    const tile = r.body.items.find((i: Row) => i.id === POST);
    assert.deepEqual([tile.stampCount, tile.isStampedByViewer], [null, null]);
    assert.ok(r.body.failedSources.includes("content_stamps"));
  });
});

describe("GET /stamps/state — the count and one's own stamp", () => {
  it("answers what was stamped, for a page that is opened again", async () => {
    assert.deepEqual((await call("GET", `/stamps/state/event/${EVENT}`)).body, { stampCount: 0, isStamped: false });
    await call("POST", "/stamps", { entityType: "event", entityId: EVENT });
    assert.deepEqual((await call("GET", `/stamps/state/event/${EVENT}`)).body, { stampCount: 1, isStamped: true });
    assert.deepEqual((await call("GET", `/stamps/state/event/${EVENT}`, undefined, CARA)).body, { stampCount: 1, isStamped: false });
    assert.deepEqual((await call("GET", `/stamps/state/profile/${BOB}`)).body, { stampCount: 0, isStamped: false }); // not the passport's /stamps/profile/:username
  });

  it("tells nothing about an item that is closed to the reader", async () => {
    tables.content_stamps = [stored(CARA, "post", BLOCKED, 1)];
    for (const type of ["post", "media"]) {
      const r = await call("GET", `/stamps/state/${type}/${BLOCKED}`);
      assert.ok(r.status === 403 || r.status === 404, `${type}: ${r.status}`);
      assert.equal("stampCount" in r.body, false);
    }
  });

  it("refuses a type or an id it does not know", async () => {
    assert.equal((await call("GET", `/stamps/state/banana/${POST}`)).status, 400);
    assert.equal((await call("GET", "/stamps/state/post/1")).status, 400);
  });

  it("never answers 'not stamped' for a stamp it could not read, and says when the count is none", async () => {
    tables.content_stamps = [stored(ALICE, "post", POST, 1)];
    failOwn = true;
    assert.equal((await call("GET", `/stamps/state/post/${POST}`)).status, 503);
    failOwn = false; failing = "content_stamps";
    assert.equal((await call("GET", `/stamps/state/post/${POST}`)).status, 503);
  });
});

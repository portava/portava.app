/**
 * Unit tests for fetchEventPostsForDiscovery — pure logic + fake DB client.
 * Run: node --import tsx/esm --test src/test/eventPostsDiscovery.test.ts
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  fetchEventPostsForDiscovery,
  _clearEventPostsCache,
  type FetchEventPostsParams,
  type DiscoveryEventPost,
} from "../lib/eventPostsDiscovery.js";

// Clear the L1 event-post cache before each test so tests that share the same
// (city, radiusKm) key ("Barcelona", 10) don't observe each other's DB fakes.
beforeEach(() => {
  _clearEventPostsCache();
});

// ── Fake Supabase client builder ───────────────────────────────────────────────

type FakeRow = Record<string, any>;

/**
 * Builds a chainable Supabase-like fake that returns the given rows.
 *
 * `failTables` answers `{ data: null, error }` — the RESOLVED failure
 * supabase-js really produces, never a throw. Without it this double modelled
 * only success, and the cache-poisoning path below was unreachable from a test.
 * `_reads` counts the table reads that were actually issued, so "the second call
 * was served from the cache" can be MEASURED rather than assumed.
 */
function fakeDb(
  tableData: Record<string, FakeRow[]>,
  failTables: ReadonlySet<string> = new Set(),
) {
  const reads: string[] = [], lists: string[] = [];
  const makeChain = (tableName: string, rows: FakeRow[]) => {
    let filtered = [...rows];
    const failure = failTables.has(tableName)
      ? { data: null, error: { message: `${tableName} read failed`, code: "57014" } }
      : null;

    const chain: any = {
      select: (cols: string) => { if (/posts!inner/.test(cols)) lists.push(tableName); return chain; },
      eq: (_col: string, _val: any) => chain,
      ilike: (_col: string, _val: any) => chain,
      is: (_col: string, _val: any) => chain,
      not: (_col: string, _op: string, _val: any) => chain,
      in: (_col: string, _vals: any[]) => chain,
      order: (_col: string, _opts?: any) => chain,
      limit: (_n: number) => chain,
      then: (resolve: (v: any) => void) => {
        resolve({ data: filtered, error: null });
        return Promise.resolve({ data: filtered, error: null });
      },
    };

    // Make `await chain` work
    Object.defineProperty(chain, Symbol.toStringTag, { value: "Promise" });
    chain[Symbol.iterator] = undefined;
    // Make it a thenable
    chain.then = (resolve: (v: any) => void, _reject?: any) => {
      reads.push(tableName);
      const result = failure ?? { data: filtered, error: null };
      resolve(result);
      return Promise.resolve(result);
    };

    return chain;
  };

  return {
    _reads: reads, _lists: lists, // `_lists`: the reads that build the list of linked posts, not those that only ask whether the links still stand
    // The linked events are public ones without limits, of somebody else; closedTripsAndEventsElsewhere.test.ts closes them.
    from: (table: string) => makeChain(table, tableData[table] ?? (table === "posts" ? (tableData.post_event_links ?? []).map((l: any) => l.posts) : undefined)
      ?? (table === "events" ? (tableData.post_event_links ?? []).map((l: any) => ({ ...l.events, host_id: "host-1", state: "open", visibility: "public" })) : [])),
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  } as any;
}

// ── Test data helpers ─────────────────────────────────────────────────────────

const BASE_POST = {
  id: "post-1",
  author_id: "author-1",
  content: "Great show tonight!",
  media_urls: [],
  location_city: "Barcelona",
  location_name: "Palau de la Música",
  location_place_id: "node/1001", // census-discovery wave 5: an OSM key, the only shape discovery_places.osm_id holds
  public_lat: 41.387,
  public_lng: 2.175,
  created_at: new Date().toISOString(),
  like_count: 10,
  comment_count: 3,
  visibility: "public",
  status: "active",
  post_status: "published",
  deleted_at: null,
  publish_eligible_at: null,
};

const BASE_EVENT = {
  id: "event-1",
  title: "Jazz Festival",
  location_lat: 41.387,
  location_lng: 2.175,
  starts_at: null,
  ends_at: null,
  location_name: "Palau de la Música",
};

// census-discovery wave 5: a real discovery_places ROW, read by osm_id in Path B's
// second step. It used to ride on each post as a pretend `discovery_places` embed,
// which production refused (PGRST200: posts.location_place_id has no foreign key).
const BASE_PLACE = {
  osm_id: "node/1001",
  name: "Palau de la Música",
  primary_category: "events",
  city: "Barcelona",
  lat: 41.387,
  lng: 2.175,
};

function makeParams(overrides: Partial<FetchEventPostsParams> = {}): FetchEventPostsParams {
  return {
    db: fakeDb({}),
    lat: 41.385,
    lng: 2.173,
    city: "Barcelona",
    radiusKm: 10,
    viewerId: "viewer-1",
    blockedIds: new Set<string>(),
    seenPostIds: new Set<string>(),
    ...overrides,
  };
}

// ── Path A: explicit event link ───────────────────────────────────────────────

describe("Path A — explicit event link", () => {
  for (const cached of [false, true]) {
    it(`withholds a private author's post after an unfollow during event access (${cached ? "cached" : "cold"})`, async () => {
      const author = BASE_POST.author_id;
      const link = { post_id: BASE_POST.id, event_id: BASE_EVENT.id, posts: BASE_POST, events: BASE_EVENT };
      const follows = [{ follower_id: "viewer-1", following_id: author }];
      const db = fakeDb({
        post_event_links: [link],
        profiles: [{ id: author, is_private: true, account_status: "active", user_account_states: [] }],
        user_follows: follows,
      });
      const read = () => fetchEventPostsForDiscovery(makeParams({ db }));
      if (cached) assert.deepEqual((await read()).map(p => p.id), [BASE_POST.id]);
      const before = db._lists.length;
      const from = db.from;
      db.from = (table: string) => {
        if (table === "events") follows.length = 0;
        return from(table);
      };
      assert.deepEqual((await read()).map(p => p.id), []);
      assert.equal(follows.length, 0, "event access was actually checked");
      assert.equal(db._lists.length, before + (cached ? 0 : 1));
      db.from = from;
      follows.push({ follower_id: "viewer-1", following_id: author });
      assert.deepEqual((await read()).map(p => p.id), [BASE_POST.id], "audience changes must not poison the shared cache");
    });
  }

  it("returns a post linked via post_event_links within radius", async () => {
    const db = fakeDb({
      post_event_links: [
        {
          post_id: BASE_POST.id,
          event_id: BASE_EVENT.id,
          posts: { ...BASE_POST },
          events: { ...BASE_EVENT },
        },
      ],
      posts: [],
    });

    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 1);
    assert.equal(results[0]!.id, "post-1");
    assert.equal(results[0]!.sourceKind, "event_link");
    assert.equal(results[0]!.linkedEventId, "event-1");
    assert.equal(results[0]!.linkedEventTitle, "Jazz Festival");
  });

  it("excludes a post whose linked event is beyond radiusKm", async () => {
    const farEvent = { ...BASE_EVENT, location_lat: 52.0, location_lng: 4.0 }; // ~1600 km away
    const db = fakeDb({
      post_event_links: [
        { post_id: BASE_POST.id, event_id: farEvent.id, posts: { ...BASE_POST }, events: farEvent },
      ],
      posts: [],
    });

    const results = await fetchEventPostsForDiscovery(makeParams({ db, radiusKm: 10 }));
    assert.equal(results.length, 0);
  });
});

// ── Path B: venue category ────────────────────────────────────────────────────

describe("Path B — venue category", () => {
  it("returns a post tagged at an events venue", async () => {
    const postWithPlace = { ...BASE_POST };
    const db = fakeDb({
      post_event_links: [],
      posts: [postWithPlace],
      discovery_places: [BASE_PLACE],
    });

    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 1);
    assert.equal(results[0]!.sourceKind, "venue_category");
    assert.equal(results[0]!.venueName, "Palau de la Música");
  });

  it("excludes a post tagged at a non-events venue", async () => {
    const nonEventPlace = { ...BASE_PLACE, primary_category: "food" };
    const postWithPlace = { ...BASE_POST };
    const db = fakeDb({
      post_event_links: [],
      posts: [postWithPlace],
      discovery_places: [nonEventPlace],
    });

    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  it("excludes a post at an events venue that is beyond radiusKm", async () => {
    const farPlace = { ...BASE_PLACE, lat: 52.0, lng: 4.0 };
    const postWithPlace = { ...BASE_POST };
    const db = fakeDb({
      post_event_links: [],
      posts: [postWithPlace],
      discovery_places: [farPlace],
    });

    const results = await fetchEventPostsForDiscovery(makeParams({ db, radiusKm: 10 }));
    assert.equal(results.length, 0);
  });
});

// ── Privacy filter ────────────────────────────────────────────────────────────

describe("Privacy filter", () => {
  it("excludes trip_only posts", async () => {
    const post = { ...BASE_POST, visibility: "trip_only" };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  it("excludes private posts", async () => {
    const post = { ...BASE_POST, visibility: "private" };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  it("includes public posts", async () => {
    const post = { ...BASE_POST, visibility: "public" };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 1);
  });
});

// ── Block filter ─────────────────────────────────────────────────────────────

describe("Block filter", () => {
  it("excludes posts from a blocked author", async () => {
    const post = { ...BASE_POST, author_id: "blocked-user" };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const blockedIds = new Set(["blocked-user"]);
    const results = await fetchEventPostsForDiscovery(makeParams({ db, blockedIds }));
    assert.equal(results.length, 0);
  });

  it("includes posts from non-blocked authors", async () => {
    const post = { ...BASE_POST };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const blockedIds = new Set(["some-other-user"]);
    const results = await fetchEventPostsForDiscovery(makeParams({ db, blockedIds }));
    assert.equal(results.length, 1);
  });
});

// ── Diversity cap ─────────────────────────────────────────────────────────────

describe("Diversity cap", () => {
  it("caps at 3 posts per venue when more than 3 posts share the same location_place_id", async () => {
    const posts = Array.from({ length: 5 }, (_, i) => ({
      ...BASE_POST,
      id: `post-${i}`,
      // same location_place_id → same groupKey
      location_place_id: "node/1001",
      created_at: new Date(Date.now() - i * 60_000).toISOString(),
    }));

    const db = fakeDb({ post_event_links: [], posts, discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.ok(results.length <= 3, `Expected ≤ 3 posts, got ${results.length}`);
  });

  it("does not cap when fewer than 3 posts share the same venue", async () => {
    const posts = Array.from({ length: 2 }, (_, i) => ({
      ...BASE_POST,
      id: `post-${i}`,
      location_place_id: "node/1001",
    }));

    const db = fakeDb({ post_event_links: [], posts, discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 2);
  });
});

// ── Deleted / inactive posts ──────────────────────────────────────────────────

describe("Status filters", () => {
  it("excludes deleted posts", async () => {
    const post = {
      ...BASE_POST,
      deleted_at: new Date().toISOString(),
    };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  it("excludes inactive posts", async () => {
    const post = { ...BASE_POST, status: "inactive" };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  // The fixture used to say post_status: "delayed_post". That is not a label of
  // the delayed_post_status enum (draft / private / pending_location_exit /
  // pending_delay / pending_safety_review / published / canceled / expired), so
  // it could not occur in the database — and the production gate compared
  // against the same impossible literal. Test and code agreed with each other
  // and both disagreed with the schema, so the suite was green while every real
  // pending post walked through. These cases use labels POST /posts and the
  // moderation path actually write.
  for (const pending of ["pending_location_exit", "pending_delay", "pending_safety_review"]) {
    it(`excludes a post whose post_status is '${pending}' (a real, writable label)`, async () => {
      const post = { ...BASE_POST, post_status: pending };
      const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
      const results = await fetchEventPostsForDiscovery(makeParams({ db }));
      assert.equal(results.length, 0, `${pending} must never reach event discovery`);
    });
  }

  it("excludes a pending post even when its publish_eligible_at has already passed", async () => {
    // Fail closed: post_status is written by the sweeper, which also applies the
    // safety-review hold. A reader must not publish on its own clock reading.
    const pastTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const post = {
      ...BASE_POST,
      post_status: "pending_delay",
      publish_eligible_at: pastTime,
    };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 0);
  });

  it("includes a published post whose publish_eligible_at is still in the future (manual release)", async () => {
    const futureTime = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const post = {
      ...BASE_POST,
      post_status: "published",
      publish_eligible_at: futureTime,
    };
    const db = fakeDb({ post_event_links: [], posts: [post], discovery_places: [BASE_PLACE] });
    const results = await fetchEventPostsForDiscovery(makeParams({ db }));
    assert.equal(results.length, 1);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// The L1 cache must not be poisoned by a failed read
// ══════════════════════════════════════════════════════════════════════════════
//
// Both fetch paths answered `[]` when their read RESOLVED with `.error` —
// supabase-js resolves rather than throws — and the merged `[]` was written into
// the 5-minute cache with a fresh timestamp. One transient error therefore
// blanked the event-posts feed for EVERY viewer of that (city, radius) bucket
// for the whole TTL, and nothing retried until it expired. "The city is quiet"
// and "the database blinked" were the same served result.

function linkRow() {
  return {
    post_id: BASE_POST.id,
    event_id: BASE_EVENT.id,
    posts: { ...BASE_POST },
    events: { ...BASE_EVENT, tags: [] },
  };
}

describe("event-posts L1 cache — a failed read is not cached", () => {
  it("a failing read serves nothing AND caches nothing: the next call retries and succeeds", async () => {
    const broken = fakeDb({ post_event_links: [linkRow()], posts: [] }, new Set(["post_event_links", "posts"]));
    const first = await fetchEventPostsForDiscovery(makeParams({ db: broken }));
    assert.equal(first.length, 0, "a failed read has nothing to serve");
    assert.ok(broken._reads.length > 0, "the fake was never consulted — this case proves nothing");

    // Same (city, radiusKm) key, healthy database, NO cache clear in between.
    const healthy = fakeDb({ post_event_links: [linkRow()], posts: [] });
    const second = await fetchEventPostsForDiscovery(makeParams({ db: healthy }));
    assert.equal(second.length, 1,
      "the blip was cached: the recovered database is not consulted for the rest of the TTL");
    assert.ok(healthy._reads.includes("post_event_links"), "the retry must actually hit the database");
  });

  it("the healthy twin: a genuinely EMPTY result IS cached, so the join is not re-run", async () => {
    // Without this, "never cache" would pass the case above and throw away the
    // entire point of the cache — every viewer of a quiet city re-running the
    // join on every request.
    const first = fakeDb({ post_event_links: [], posts: [] });
    const a = await fetchEventPostsForDiscovery(makeParams({ db: first }));
    assert.equal(a.length, 0);
    assert.ok(first._reads.length > 0, "the first call must read");

    const second = fakeDb({ post_event_links: [linkRow()], posts: [] });
    const b = await fetchEventPostsForDiscovery(makeParams({ db: second }));
    assert.equal(second._reads.length, 0,
      "a healthy empty result must be served from the cache, not re-fetched");
    assert.equal(b.length, 0);
  });

  it("a PARTIAL failure still serves the healthy path, and still caches nothing", async () => {
    // Path A unreadable, Path B fine. Event posts are a supplementary feed and
    // have always failed open; what must not happen is the half-answer being
    // frozen in for five minutes.
    const post = { ...BASE_POST };
    const partial = fakeDb({ post_event_links: [linkRow()], posts: [post], discovery_places: [BASE_PLACE] }, new Set(["post_event_links"]));
    const first = await fetchEventPostsForDiscovery(makeParams({ db: partial }));
    assert.equal(first.length, 1, "the readable path's posts are still served");

    const healthy = fakeDb({ post_event_links: [linkRow()], posts: [post], discovery_places: [BASE_PLACE] });
    const second = await fetchEventPostsForDiscovery(makeParams({ db: healthy }));
    assert.ok(healthy._reads.includes("post_event_links"),
      "a half-read answer must not be cached — the next call has to try Path A again");
    assert.equal(second.length, 1);
  });
});

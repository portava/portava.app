/**
 * A place that somebody sent away in Compass stays away in Discovery.
 *
 * The menu on a card of For You ("Not interested", "Hide this", "Already went")
 * tells Compass alone, also for a card that is a row of Discovery's own list.
 * Compass keeps the id in `compass_user_preferences.ignored_item_ids`, and the
 * lists of Discovery never asked for it: the card said "This item will be
 * hidden" and the next answer brought the place back.
 *
 * Driven through the real feedback engine, the real reset of Compass and the
 * real routes of Discovery over one store, so the two sides have to agree about
 * the spelling of an id.
 *
 *   D1  what lasts and what does not: each kind of feedback
 *   D2  every spelling of an id names the same place, and nothing else
 *   D3  one venue under two ids: the catalogue's row and the map data's
 *   D4  the four serve paths of GET /discovery
 *   D5  the later pages, the total and the count agree
 *   D6  the feed and the community list, also for the cards on the screen
 *   D7  a restored place is back; nobody else sees a change
 *   D8  a list that could not be read is said, and nothing is withheld for it
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/discoveryCompassDismissal.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import pino from "pino";
import discoveryRouter, { _clearTestCacheEntry, _clearTestCompassCache, _testCacheKeys } from "../routes/discovery.js";
import compassRouter from "../routes/compass.js";
import { processFeedback, type FeedbackAction } from "../compass/CompassFeedbackEngine.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestClient } from "../lib/http.js";
import { invalidateServeLogFlagCache } from "../lib/discoveryServeLog.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { invalidateDiscoveryEngineModeCache } from "../lib/discoveryEngineMode.js";
import { newWorld, worldClient, flag, communityRow, overpassBody, type WorldState } from "./helpers/fakeDiscoveryWorld.js";

const TOKEN = "tok-sent-away", OTHER_TOKEN = "tok-somebody-else";
const VIEWER = "0a5f0000-0000-4000-8000-000000000001", OTHER = "0a5f0000-0000-4000-8000-000000000002";

/** A traveler's own pick, which no map data knows. */
const CORNER = "11111111-1111-4111-8111-00000000000a";
/** A pick that was seeded from the map data: the same venue as node/71, so the merge leaves it out. */
const TACO = "11111111-1111-4111-8111-00000000000b";
/** A row of the place registry. */
const MUSEUM = "22222222-2222-4222-8222-00000000000c";
const ALL = ["node/71", "node/72", `db/${CORNER}`, `db/${MUSEUM}`].sort();

const AT = "destination=Miami&lat=25.77&lng=-80.19&radiusKm=10";
const LIST = `/discovery?${AT}&category=food`;
const FOR_YOU = `/discovery?${AT}&category=for_you`;
const COUNTS = `/discovery/counts?${AT}`;
const FEED = "/discovery/feed?city=Miami&lat=25.77&lng=-80.19&radiusKm=10&category=food";
const COMMUNITY = "/discovery/community?city=Miami";

let mapData: Array<{ id: number; name: string; amenity?: string }> = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const s = String(typeof url === "string" ? url : (url as URL).href ?? "");
  if (s.includes("overpass")) return new Response(JSON.stringify(overpassBody(mapData)), { status: 200, headers: { "content-type": "application/json" } });
  if (s.includes("nominatim.openstreetmap.org")) throw new Error("Network blocked in test environment");
  return realFetch(url, init);
}) as typeof globalThis.fetch;

let w: WorldState;
let client: any;

/** The shared world records writes. What Compass keeps of a person has to be there on the next read. */
function keeping(world: WorldState): any {
  const inner = worldClient(world);
  const kept = new Set(["compass_user_preferences", "compass_recent_context"]);
  return {
    ...inner,
    from(table: string) {
      if (!kept.has(table)) return inner.from(table);
      const rows = () => (world.tables[table] ??= []);
      const ok = Promise.resolve({ data: null, error: null });
      return Object.assign(inner.from(table), {
        upsert(row: any) {
          const held = rows().find((r) => r.user_id === row.user_id);
          if (held) Object.assign(held, row); else rows().push({ ...row });
          return ok;
        },
        update: (patch: any) => ({ eq: (c: string, v: unknown) => { for (const r of rows()) if (r[c] === v) Object.assign(r, patch); return ok; } }),
        delete: () => ({ eq: (c: string, v: unknown) => { world.tables[table] = rows().filter((r) => r[c] !== v); return ok; } }),
      });
    },
  };
}

function use(tables: Record<string, any[]> = {}): void {
  w = newWorld({
    users: { [TOKEN]: VIEWER, [OTHER_TOKEN]: OTHER },
    tables: {
      feature_flags: [flag("discovery_serve_log_enabled", true)],
      discovery_places: [
        communityRow(CORNER, { name: "Ana's corner" }),
        communityRow(TACO, { name: "OSM Taco", tag: "osm:node/71", source: "osm" }),
      ],
      places: [{
        id: MUSEUM, name: "Museum of Bread", city: "Miami", primary_category: "food", status: "active",
        latitude: 25.9, longitude: -80.3, merged_into_place_id: null, moderation_status: "visible",
      }],
      profiles: [VIEWER, OTHER].map((id) => ({ id, account_status: "active" })),
      blocks: [], user_mutes: [], rank_events: [], intel_coverage_snapshots: [],
      compass_user_preferences: [], compass_recent_context: [],
      ...tables,
    },
  });
  client = keeping(w);
  _setTestServiceClient(client);
  _setTestClient(client, true);
}

let server: Server;
let base = "";
before(async () => {
  server = createServer(express()
    .use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); })
    .use(discoveryRouter).use(compassRouter));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => {
  globalThis.fetch = realFetch;
  _setTestServiceClient(null);
  await new Promise<void>((r) => server.close(() => r()));
});
const forget = () => {
  for (const key of _testCacheKeys()) _clearTestCacheEntry(key);
  _clearTestCompassCache();
  invalidateServeLogFlagCache(); invalidateFlagsCache(); invalidateDiscoveryEngineModeCache();
};
beforeEach(() => {
  forget();
  mapData = [{ id: 71, name: "OSM Taco", amenity: "fast_food" }, { id: 72, name: "Cafe Luz" }];
  use();
});

async function ask(path: string, token: string | null = TOKEN, method = "GET"): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await realFetch(`${base}${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
async function get(path: string, token: string | null = TOKEN): Promise<any> {
  const answer = await ask(path, token);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
}
const ids = (body: any): string[] => (body.places ?? body.items).map((p: any) => p.id).sort();
const without = (...gone: string[]) => ALL.filter((id) => !gone.includes(id));

/** What the menu on a card sends when the card is a row of Discovery's own list. */
async function say(action: FeedbackAction, id: string, userId = VIEWER): Promise<void> {
  const result = await processFeedback(client, userId, { action, recommendationId: id, itemType: "place", category: "food" });
  assert.equal(result.updated, true, `precondition: Compass accepted ${action}`);
}
/** The list as it is stored, for spellings that arrive inside a signed token. */
function stored(...list: unknown[]): void {
  w.tables.compass_user_preferences = [{ user_id: VIEWER, ignored_item_ids: list }];
}

it("PRECONDITION: with nothing sent away the list, its total, the count and the feed hold all four places", async () => {
  const list = await get(LIST);
  assert.deepEqual(ids(list), ALL);
  assert.equal(list.total, ALL.length);
  assert.equal(list.refusal, undefined);
  assert.equal((await get(COUNTS)).counts.food, ALL.length);
  assert.deepEqual(ids(await get(FEED)), ALL);
  assert.deepEqual(ids(await get(COMMUNITY)), [CORNER, TACO]);
});

describe("D1 — what lasts and what does not", () => {
  for (const action of ["not_interested", "hide_this", "already_went"] as const) {
    it(`"${action}" removes the place from the list, the total and the count`, async () => {
      await say(action, "node/72");
      const list = await get(LIST);
      assert.deepEqual(ids(list), without("node/72"));
      assert.equal(list.total, ALL.length - 1);
      assert.equal(list.refusal, undefined, "a list that was read is a whole answer");
      assert.equal((await get(COUNTS)).counts.food, ALL.length - 1);
    });
  }

  for (const action of ["not_now", "show_less", "not_my_vibe", "too_expensive", "wrong_city", "not_safe", "save", "show_more"] as const) {
    it(`"${action}" is no lasting dismissal: the place stays`, async () => {
      await say(action, "node/72");
      assert.deepEqual(ids(await get(LIST)), ALL);
      assert.equal((await get(COUNTS)).counts.food, ALL.length);
    });
  }
});

describe("D2 — every spelling of an id", () => {
  for (const [spelling, gone] of [
    [`db/${CORNER}`, `db/${CORNER}`], [`place:${CORNER}`, `db/${CORNER}`], [CORNER, `db/${CORNER}`], [`comm/${CORNER}`, `db/${CORNER}`],
    [`db/${MUSEUM}`, `db/${MUSEUM}`], [MUSEUM, `db/${MUSEUM}`], [CORNER.toUpperCase(), `db/${CORNER}`], ["node/72", "node/72"],
  ] as const) {
    it(`${spelling.replace(/[0-9a-f-]{36}/i, (id) => `<${id.slice(-1)}>`)} removes that place and no other`, async () => {
      stored(spelling);
      assert.deepEqual(ids(await get(LIST)), without(gone));
      assert.equal((await get(COUNTS)).counts.food, ALL.length - 1);
    });
  }

  it("a gem, an event and another map id are not that place", async () => {
    stored(`gem:${CORNER}`, "33333333-3333-4333-8333-000000000003", "way/72", "node/7", "");
    assert.deepEqual(ids(await get(LIST)), ALL);
  });
});

describe("D3 — one venue under two ids", () => {
  it("a pick sent away under its own id does not come back as the map data's row of the same venue", async () => {
    stored(`place:${TACO}`);
    const list = await get(LIST);
    assert.deepEqual(ids(list), without("node/71"));
    assert.equal(list.total, ALL.length - 1);
    assert.equal((await get(COUNTS)).counts.food, ALL.length - 1);
    assert.deepEqual(ids(await get(FEED)), without("node/71"));
  });

  it("a place of the map data that was sent away does not come back as the pick that was seeded from it", async () => {
    await say("hide_this", "node/71");
    assert.deepEqual(ids(await get(COMMUNITY)), [CORNER]);
    mapData = []; // the map data has nothing, so the merge lets the pick in
    forget();
    assert.deepEqual(ids(await get(LIST)), [`db/${CORNER}`, `db/${MUSEUM}`]);
  });

  it("a pick that names its place on the map takes no other branch of the chain with it", async () => {
    mapData.push({ id: 73, name: "OSM Taco", amenity: "fast_food" }); // the same name at the same spot, as the merge sees it
    stored(`place:${TACO}`);
    assert.deepEqual(ids(await get(LIST)), [...without("node/71"), "node/73"].sort());
  });

  it("a pick that names no place on the map takes the venue that stands for it", async () => {
    mapData.push({ id: 74, name: "Ana's Corner" });
    assert.deepEqual(ids(await get(LIST)), [...without(`db/${CORNER}`), "node/74"].sort(), "precondition: the map data's row stands for the pick");
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), without(`db/${CORNER}`));
  });

  it("another branch of the same name stays", async () => {
    w.tables.discovery_places!.push(communityRow("11111111-1111-4111-8111-00000000000d", { name: "OSM Taco", lat: 25.6, lng: -80.4 }));
    stored(`place:${TACO}`);
    assert.deepEqual(ids(await get(LIST)), [...without("node/71"), "db/11111111-1111-4111-8111-00000000000d"].sort());
  });
});

describe("D4 — the four serve paths of GET /discovery", () => {
  const pathOf = (body: any) => typeof body.meta?.cacheLevel === "string" ? body.meta.cacheLevel : body.cached ? "compass_hit" : "compass_fresh";

  it("the cold read and the page from the memory of the server", async () => {
    await say("not_interested", "node/72");
    for (const expected of ["miss", "L1"]) {
      const list = await get(LIST);
      assert.equal(pathOf(list), expected);
      assert.deepEqual(ids(list), without("node/72"));
    }
  });

  it("a place that is sent away after the page was kept is gone from the kept page", async () => {
    assert.deepEqual(ids(await get(LIST)), ALL);
    await say("not_interested", "node/72");
    const list = await get(LIST);
    assert.equal(pathOf(list), "L1");
    assert.deepEqual(ids(list), without("node/72"));
  });

  it("the order of Compass, fresh and kept", async () => {
    w.tables.feature_flags!.push(flag("COMPASS_V1_RULE_BASED_ENABLED", true));
    mapData = []; // a page of map data that was kept (L1) answers first, and the order of Compass is not asked for
    const ours = [`db/${CORNER}`, `db/${TACO}`, `db/${MUSEUM}`];
    const first = await get(FOR_YOU);
    assert.equal(pathOf(first), "compass_fresh");
    assert.deepEqual(ids(first), ours);
    await say("hide_this", `db/${CORNER}`);
    const kept = await get(FOR_YOU);
    assert.equal(pathOf(kept), "compass_hit");
    assert.deepEqual(ids(kept), ours.slice(1));
    _clearTestCompassCache();
    const fresh = await get(FOR_YOU);
    assert.equal(pathOf(fresh), "compass_fresh");
    assert.deepEqual(ids(fresh), ours.slice(1));
  });
});

it("D5 — page 1, page 2, the total and the count are about the same places", async () => {
  mapData = Array.from({ length: 27 }, (_, i) => ({ id: 100 + i, name: `Cafe ${i}` }));
  const whole = [...mapData.map((n) => `node/${n.id}`), `db/${CORNER}`, `db/${TACO}`, `db/${MUSEUM}`].sort();
  const gone = ["node/100", "node/126", `db/${CORNER}`];
  for (const id of gone) await say("hide_this", id);
  await get(LIST); // both pages come from the kept list: a first page that was just fetched has another order, without a walk
  const first = await get(LIST), second = await get(`${LIST}&cursor=${first.cursor}`);
  assert.equal(first.places.length, 20);
  assert.equal(second.cursor, null);
  assert.deepEqual([...ids(first), ...ids(second)].sort(), whole.filter((id) => !gone.includes(id)));
  assert.equal(first.total, whole.length - gone.length);
  assert.equal(second.total, first.total);
  assert.equal((await get(COUNTS)).counts.food, first.total);
});

it("D5 — a place that is sent away between two pages starts the walk again, so no page is skipped or repeated", async () => {
  const before = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "a secret of this test";
  try {
    mapData = Array.from({ length: 27 }, (_, i) => ({ id: 100 + i, name: `Cafe ${i}` }));
    const walk = async () => {
      const first = await get(`${LIST}&walk=start`);
      return { first, next: () => ask(`${LIST}&cursor=${first.cursor}&walk=${first.pageWalk}`) };
    };
    const begun = await walk();
    await say("hide_this", begun.first.places[0].id);
    const broken = await begun.next();
    assert.equal(broken.status, 409);
    assert.equal(broken.body.error, "discovery_walk_changed");
    const again = await walk(), rest = await again.next();
    const all = [...ids(again.first), ...ids(rest.body)];
    assert.equal(new Set(all).size, 29);
    assert.equal(all.length, 29);
    assert.ok(!all.includes(begun.first.places[0].id));
  } finally {
    if (before === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = before;
  }
});

describe("D6 — the feed and the community list", () => {
  it("the feed leaves it out", async () => {
    await say("not_interested", `db/${CORNER}`);
    const feed = await get(FEED);
    assert.deepEqual(ids(feed), without(`db/${CORNER}`));
    assert.equal(feed.total, ALL.length - 1);
  });

  it("the community list leaves it out, and a card on the screen is withdrawn", async () => {
    assert.deepEqual((await get(`${COMMUNITY}&ids=${CORNER},${TACO}`)).still.sort(), [CORNER, TACO]);
    await say("not_interested", `comm/${CORNER}`);
    const list = await get(COMMUNITY);
    assert.deepEqual(ids(list), [TACO]);
    assert.equal(list.total, 1);
    assert.equal(list.refusal, undefined);
    assert.deepEqual((await get(`${COMMUNITY}&ids=${CORNER},${TACO}`)).still, [TACO]);
  });
});

describe("D7 — restored, and nobody else", () => {
  it("a reset of Compass brings the place back to every list", async () => {
    await say("not_interested", "node/72");
    await say("hide_this", `db/${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), without("node/72", `db/${CORNER}`));
    const reset = await ask("/compass/context", TOKEN, "DELETE");
    assert.deepEqual(reset.body, { ok: true });
    assert.deepEqual(ids(await get(LIST)), ALL);
    assert.equal((await get(COUNTS)).counts.food, ALL.length);
    assert.deepEqual(ids(await get(FEED)), ALL);
    assert.deepEqual(ids(await get(COMMUNITY)), [CORNER, TACO]);
  });

  it("another account keeps the place", async () => {
    await say("not_interested", "node/72");
    await say("hide_this", `db/${CORNER}`);
    const list = await get(LIST, OTHER_TOKEN);
    assert.deepEqual(ids(list), ALL);
    assert.equal(list.total, ALL.length);
    assert.equal((await get(COUNTS, OTHER_TOKEN)).counts.food, ALL.length);
    assert.deepEqual(ids(await get(FEED, OTHER_TOKEN)), ALL);
    assert.deepEqual(ids(await get(COMMUNITY, OTHER_TOKEN)), [CORNER, TACO]);
  });

  it("somebody who is not signed in sees no change, and nobody's list is read for them", async () => {
    await say("not_interested", "node/72");
    w.errorTables.add("compass_user_preferences");
    w.reads.length = 0;
    for (const path of [LIST, FEED]) {
      const body = await get(path, null);
      assert.deepEqual(ids(body), ALL);
      assert.equal(body.refusal, undefined);
    }
    const counts = await ask(COUNTS, null);
    assert.equal(counts.body.counts.food, ALL.length);
    assert.equal(counts.body.refusal, undefined);
    assert.equal(counts.headers.get("cache-control"), "public, max-age=300");
    const community = await get(COMMUNITY, null);
    assert.deepEqual(ids(community), [CORNER, TACO]);
    assert.equal(community.refusal, undefined);
    assert.ok(!w.reads.includes("compass_user_preferences"), "the list of a person was asked for without a person");
  });
});

describe("D8 — a list that could not be read", () => {
  const PREFERENCES = "compass_user_preferences";
  const broken: Array<[string, () => void]> = [
    ["the read fails", () => w.errorTables.add(PREFERENCES)],
    ["the list is not a list", () => { w.tables[PREFERENCES] = [{ user_id: VIEWER, ignored_item_ids: "node/72" }]; }],
  ];
  for (const [name, breakIt] of broken) {
    it(`${name}: the lists are served and say that they are not whole`, async () => {
      breakIt();
      for (const [path, code] of [
        [LIST, "dismissed_set_read_failed"], [FEED, "feed_places_read_failed"], [COMMUNITY, "community_dismissals_unreadable"],
      ] as const) {
        const { refusal, ...body } = await get(path);
        assert.ok(ids(body).length > 0, "a preference that could not be read must not empty the page");
        assert.equal(refusal?.coverage, "partial", path);
        assert.equal(refusal.code, code);
        assert.deepEqual(refusal.failedSources, [PREFERENCES]);
      }
    });

    it(`${name}: the counts are served and say that they are not whole`, async () => {
      breakIt();
      const answer = await ask(COUNTS);
      assert.equal(answer.body.counts.food, ALL.length);
      assert.equal(answer.body.refusal?.coverage, "partial");
      assert.equal(answer.body.refusal.code, "dismissed_set_read_failed");
      assert.deepEqual(answer.body.refusal.failedSources, [PREFERENCES]);
      assert.doesNotMatch(answer.headers.get("cache-control") ?? "", /public/);
    });

    it(`${name}: a card on the screen stays, because nothing was decided about it`, async () => {
      breakIt();
      assert.equal((await ask(`${COMMUNITY}&ids=${CORNER}`)).status, 503);
    });
  }

  it("Discovery's own list and the one of Compass are named apart", async () => {
    w.errorTables.add("rank_events");
    assert.deepEqual((await get(LIST)).refusal?.failedSources, ["rank_events"]);
    assert.deepEqual((await get(COUNTS)).refusal?.failedSources, ["rank_events"]);
    w.errorTables.add(PREFERENCES);
    const { refusal } = await get(LIST);
    assert.deepEqual(refusal?.failedSources, ["rank_events", PREFERENCES]);
    assert.equal(refusal.code, "dismissed_set_read_failed");
  });
});

it("D9 — Discovery's own \"Not interested\" leaves the count as it leaves the list", async () => {
  w.tables.rank_events!.push({ user_id: VIEWER, item_id: "node/72", surface: "discovery", outcome: "dismiss", served_at: "2026-09-01T00:00:00.000Z" });
  const list = await get(LIST);
  assert.deepEqual(ids(list), without("node/72"));
  assert.equal((await get(COUNTS)).counts.food, list.total);
});

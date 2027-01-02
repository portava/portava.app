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
 *   D9  the dismissals of Discovery itself, in the counts
 *   D10 the twin is found by what our tables know, not by what this list holds
 *   D11 nothing goes that nobody sent away
 *   D12 the place page, a sign-in that cannot be checked, and what it costs
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/discoveryCompassDismissal.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import express from "express";
import pino from "pino";
import discoveryRouter, { _clearTestCacheEntry, _clearTestCompassCache, _testCacheKeys, readCompassPlace } from "../routes/discovery.js";
import compassRouter from "../routes/compass.js";
import { familyOf, rowSpot, whatWasSentAway, withoutSentAway } from "../lib/discoverySentAway.js";
import { lastingDismissals } from "../lib/lastingDismissals.js"; import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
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
  if (s.includes("overpass")) return new Response(JSON.stringify(overpassBody(mapData.map((row) => ({ lat: 25.7704, lon: -80.1903, ...row })))), { status: 200, headers: { "content-type": "application/json" } });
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
before(async () => { await awaitLoggerTransportReady(); // one test stops the clock
  server = createServer(express()
    .use(express.json(), (req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); })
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

describe("D3 — a row of our tables says what it is", () => {
  it("without a position it has none, and does not stand where the map begins", () => {
    const { lat, lng } = rowSpot("pick", { id: "x", name: "Nowhere", lat: null, lng: null });
    assert.deepEqual([lat, lng], [null, null]);
    assert.deepEqual(rowSpot("registry", { id: "y", name: null, latitude: "1.5", longitude: 2, primary_category: "park" }), { id: "y", kind: "registry", name: "", lat: 1.5, lng: 2, family: familyOf("park") });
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

/** What the menu of Discovery itself writes. */
const ownDismissal = (id: string) => void w.tables.rank_events!.push({ user_id: VIEWER, item_id: id, surface: "discovery", outcome: "dismiss", served_at: "2026-09-01T00:00:00.000Z" });
const SECOND = "11111111-1111-4111-8111-0000000000a2";
const picks = (...rows: any[]) => void (w.tables.discovery_places = rows);
const listOf = (category: string) => `/discovery?${AT}&category=${category}`;

/** Only the question for the links fails; moderation reads the same tables. */
function breakLinks(answer: any = { data: [], error: { message: "timeout" }, count: 0 }) {
  const { from } = client;
  client.from = (table: string) => {
    const query = from(table), { in: among } = query;
    return Object.assign(query, { in: (column: string, values: unknown[]) => column === "canonical_location_id" ? Promise.resolve(answer) : among(column, values) });
  };
  return () => { client.from = from; };
}

/** The made-up world hands out whole rows. The database hands out the columns that were asked for. */
function projecting() {
  const { from } = client;
  client.from = (table: string) => {
    const query = from(table), { select, then } = query;
    let asked = "";
    return Object.assign(query, {
      select: (columns: string) => { asked = columns; select(columns); return query; },
      then: (ok: any, no: any) => then((answer: any) => ({ ...answer, data: answer.data?.map((row: any) => Object.fromEntries(Object.entries(row).filter(([column]) => new RegExp(`\\b${column}\\b`).test(asked)))) ?? answer.data }), undefined).then(ok, no),
    });
  };
  return { restore: () => { client.from = from; } };
}

describe("D10 — the twin is found by what our tables know, not by what this list holds", () => {
  it("the pick is in another category than the row of the map data", async () => {
    mapData = [{ id: 71, name: "City Museum" }];
    picks(communityRow(TACO, { name: "City Museum", tag: "osm:node/71", source: "osm", category: "museum", primary_category: "events" }));
    w.tables.places = [];
    assert.deepEqual(ids(await get(listOf("places"))), ["node/71"], "precondition");
    stored(`place:${TACO}`);
    assert.deepEqual(ids(await get(listOf("places"))), []);
    assert.deepEqual(ids(await get(listOf("events"))), []);
    assert.equal((await get(COUNTS)).counts.places, 0);
    assert.deepEqual(ids(await get(FEED.replace("category=food", "category=places"))), []);
  });

  it("the pick is beyond the sixty rows that a list reads", async () => {
    const many = Array.from({ length: 60 }, (_, i) => communityRow(`44444444-4444-4444-8444-0000000000${String(i).padStart(2, "0")}`, { name: `Spot ${i}`, saved_count: 9 }));
    picks(...many, communityRow(TACO, { name: "OSM Taco", tag: "osm:node/71", source: "osm", saved_count: 0 }));
    const total = (await get(LIST)).total;
    stored(`place:${TACO}`);
    const list = await get(LIST), rest = [];
    for (let cursor = list.cursor; cursor; ) { const next = await get(`${LIST}&cursor=${cursor}`); rest.push(...ids(next)); cursor = next.cursor; }
    assert.equal(list.total, total - 1);
    assert.ok(![...ids(list), ...rest].includes("node/71"));
  });

  it("somebody else gave the pick and was blocked since", async () => {
    w.tables.profiles!.push({ id: SECOND, account_status: "active" });
    mapData.push({ id: 74, name: "Ana's Corner" });
    w.tables.discovery_places![0].submitted_by = SECOND;
    stored(`place:${CORNER}`);
    w.tables.blocks = [{ blocker_id: VIEWER, blocked_id: SECOND }];
    w.tables.user_mutes = [{ user_id: VIEWER, muted_user_id: SECOND, muter_id: VIEWER, muted_id: SECOND }];
    assert.ok(!ids(await get(LIST)).includes("node/74"));
  });

  it("the pick is linked to a row of the registry that has another name, and the other way round", async () => {
    picks(communityRow(CORNER, { name: "Bread Museum", canonical_location_id: MUSEUM }));
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"]);
    stored(`db/${MUSEUM}`);
    assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"]);
    assert.deepEqual(ids(await get(COMMUNITY)), []);
  });

  it("a place of the map data and the pick or the registry row that only a link joins to it", async () => {
    picks(communityRow(TACO, { name: "El Taco", tag: null, osm_id: "node/71", source: "osm" }));
    w.tables.external_place_references = [{ provider: "osm", provider_place_id: "node/71", place_id: MUSEUM }, { provider: "fsq", provider_place_id: "node/72", place_id: MUSEUM }];
    await say("hide_this", "node/71");
    assert.deepEqual(ids(await get(COMMUNITY)), []);
    assert.deepEqual(ids(await get(LIST)), ["node/72"]);
    stored(`db/${MUSEUM}`); // and back along the same links, over the map to the pick
    assert.deepEqual(ids(await get(LIST)), ["node/72"]);
    assert.deepEqual(ids(await get(COMMUNITY)), []);
  });

  it("the order of Compass, fresh and kept, finds it too", async () => {
    w.tables.feature_flags!.push(flag("COMPASS_V1_RULE_BASED_ENABLED", true));
    mapData = [];
    picks(communityRow(CORNER, { name: "Bread Museum", canonical_location_id: MUSEUM, primary_category: "events", category: "events" }), communityRow(SECOND, { name: "Somewhere else" }));
    w.tables.places![0].latitude = 25.77; w.tables.places![0].longitude = -80.19;
    const before = await get(FOR_YOU);
    assert.ok(ids(before).includes(`db/${MUSEUM}`), "precondition");
    await say("hide_this", `place:${CORNER}`);
    const kept = await get(FOR_YOU);
    assert.equal(kept.cached, true);
    assert.deepEqual(ids(kept), [`db/${SECOND}`]);
    _clearTestCompassCache();
    const fresh = await get(FOR_YOU);
    assert.equal(fresh.cached, false);
    assert.deepEqual(ids(fresh), [`db/${SECOND}`]);
  });

  it("every one of five hundred dismissals counts, and is followed to its twin", async () => {
    const others = (n: number, from: number) => Array.from({ length: n }, (_, i) => `place:55555555-5555-4555-8555-${String(from + i).padStart(12, "0")}`);
    const last = "99999999-9999-4999-8999-00000000000b";
    picks(communityRow(last, { name: "El Taco", tag: "osm:node/71", source: "osm" }));
    stored(...others(249, 0), `place:${last}`, ...others(249, 300), "node/72");
    assert.deepEqual(ids(await get(LIST)), [`db/${MUSEUM}`]);
  });

  it("a pick that names its place on the map in the column for it, and a link of another provider that names nothing", async () => {
    picks(communityRow(TACO, { name: "El Taco", osm_id: "node/71" }));
    w.tables.external_place_references = [{ provider: "fsq", provider_place_id: "node/72", place_id: MUSEUM }];
    stored(`place:${TACO}`);
    assert.deepEqual(ids(await get(LIST)), ["node/72", `db/${MUSEUM}`].sort());
    stored("node/72");
    assert.deepEqual(ids(await get(LIST)), ["node/71", `db/${TACO}`, `db/${MUSEUM}`].sort());
  });

  it("a row of the registry, without any link, stands for the same venue as the map's and as the pick", async () => {
    const at = { lat: 25.9, lng: -80.3 };
    mapData.push({ id: 75, name: "museum of bread", lat: 25.9001, lon: -80.3001 } as any);
    picks(communityRow(CORNER, { name: "Museum of Bread", ...at, category: "events", primary_category: "events" }));
    stored(`db/${MUSEUM}`);
    assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"]);
    const columns = projecting();
    assert.deepEqual(ids(await get(COMMUNITY)), []);
    columns.restore();
    mapData.pop(); forget();
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"]);
  });
});

describe("D10 — and by what was merged", () => {
  it("a row of the registry that was merged into another one, and a pick that is linked to it", async () => {
    const before = "22222222-2222-4222-8222-0000000000c9";
    w.tables.places!.push({ ...w.tables.places![0], id: before, name: "Bread House", status: "merged", merged_into_place_id: MUSEUM });
    picks(communityRow(CORNER, { name: "Bread Museum", canonical_location_id: before, category: "events", primary_category: "events" }));
    for (const one of [`db/${before}`, `place:${CORNER}`]) {
      stored(one);
      assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"], one);
    }
  });
});

describe("D11 — nothing goes that nobody sent away", () => {
  for (const [how, dismiss] of [["in Compass", () => stored(`place:${CORNER}`)], ["on a card of Discovery", () => ownDismissal(`db/${CORNER}`)]] as const) {
    it(`two picks of one name, close to each other: only the one that was sent away ${how}`, async () => {
      w.tables.discovery_places!.push(communityRow(SECOND, { name: "Ana's corner", lat: 25.7705, lng: -80.1903 }));
      dismiss();
      const list = await get(LIST);
      assert.deepEqual(ids(list), [...without(`db/${CORNER}`), `db/${SECOND}`].sort());
      assert.equal((await get(COUNTS)).counts.food, list.total);
      assert.deepEqual(ids(await get(COMMUNITY)), [TACO, SECOND].sort());
    });
  }

  it("rows of one name without a position", async () => {
    picks(...[CORNER, SECOND].map((id) => communityRow(id, { name: "Street food stall", lat: null, lng: null })));
    stored(`place:${CORNER}`);
    assert.ok(ids(await get(LIST)).includes(`db/${SECOND}`));
    Object.assign(w.tables.places![0], { name: "Street food stall", latitude: null, longitude: null });
    stored(`db/${MUSEUM}`);
    assert.deepEqual(ids(await get(COMMUNITY)), [CORNER, SECOND].sort());
  });

  it("two rows of one name that both have no position are not at one spot", () => {
    const rows = (["registry", "pick"] as const).map((kind, i) => ({ id: `db/${[MUSEUM, CORNER][i]}`, kind, name: "Street food stall", lat: null, lng: null, family: "food" as const }));
    assert.deepEqual(withoutSentAway(rows, new Map([[MUSEUM, { kinds: new Set(["registry" as const]), spots: [] }]]), (row) => row), [rows[1]]);
  });

  it("another pick of the same name, where the one that was sent away is not in the list itself", async () => {
    picks(communityRow(CORNER, { name: "Ana's corner", category: "events", primary_category: "events" }), communityRow(SECOND, { name: "Ana's corner" }));
    stored(`place:${CORNER}`);
    assert.ok(ids(await get(LIST)).includes(`db/${SECOND}`));
  });

  it("another branch, where the one that the pick names on the map is out of reach", async () => {
    mapData = [{ id: 73, name: "OSM Taco" }];
    stored(`place:${TACO}`);
    assert.ok(ids(await get(LIST)).includes("node/73"));
  });

  it("of two branches on the map only the one at the spot of the pick", async () => {
    mapData = [{ id: 82, name: "Starbucks", lat: 25.7657, lon: -80.1949 }, { id: 81, name: "Starbucks", lat: 25.7652, lon: -80.1949 }] as any;
    picks(communityRow(CORNER, { name: "Starbucks", lat: 25.7651, lng: -80.1949 }));
    w.tables.places = [];
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), ["node/82"]);
    picks(communityRow(SECOND, { name: "Starbucks", lat: 25.7656, lng: -80.1949 })); // and a pick at the spot of the other one
    stored(`place:${SECOND}`);
    assert.deepEqual(ids(await get(LIST)), ["node/81"]);
    picks(communityRow(CORNER, { name: "Starbucks", lat: 25.7651, lng: -80.1949 }));
    stored(`place:${CORNER}`, "node/81"); // the twin is gone under its own id already: the next branch is not taken in its place
    assert.deepEqual(ids(await get(LIST)), ["node/82"]);
  });

  it("a branch of the same name that is not at the spot, although the merge takes the two for one", async () => {
    mapData = [{ id: 82, name: "Starbucks", lat: 25.7667, lon: -80.1949 }] as any;
    picks(communityRow(CORNER, { name: "Starbucks", lat: 25.7651, lng: -80.1949 }));
    w.tables.places = [];
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(LIST)), ["node/82"]);
  });

  it("the twin is the one at the spot, also where the merge does not see that the two are one", async () => {
    mapData = [{ id: 81, name: "Starbucks", lat: 25.7651, lon: -80.19501 }] as any; // ten metres on, over the edge of a square of the merge
    picks(communityRow(CORNER, { name: "Starbucks", lat: 25.7651, lng: -80.1949 }));
    w.tables.places = [];
    assert.deepEqual(ids(await get(LIST)), [`db/${CORNER}`, "node/81"], "precondition");
    for (const one of [`place:${CORNER}`, "node/81"]) { stored(one); assert.deepEqual(ids(await get(LIST)), [], one); }
  });

  it("a card on the screen that the list shows: the phone asks about some cards, and the nearest of these is another one", async () => {
    Object.assign(w.tables.places![0], { latitude: 25.77, longitude: -80.19 });
    picks(communityRow(CORNER, { name: "Museum of Bread", lat: 25.7701 }), communityRow(SECOND, { name: "Museum of Bread", lat: 25.7705 }));
    stored(`db/${MUSEUM}`);
    assert.deepEqual(ids(await get(COMMUNITY)), [SECOND]);
    assert.deepEqual((await get(`${COMMUNITY}&ids=${SECOND}`)).still, [SECOND]);
    w.tables.discovery_places![1].canonical_location_id = MUSEUM; // a link holds for one card as well
    forget(); stored(`db/${MUSEUM}`, "node/9");
    assert.deepEqual((await get(`${COMMUNITY}&ids=${SECOND}`)).still, []);
  });

  it("a place whose name and position a phone wrote on the row of another one", async () => {
    w.tables.discovery_places!.push(communityRow(SECOND, { name: "Museum of Bread", city: "", osm_id: "node/72", source: "osm", lat: 25.9, lng: -80.3, category: "events", primary_category: "events" }));
    stored("node/72");
    assert.deepEqual(ids(await get(LIST)), without("node/72"));
  });

  it("the other pick of one name, while the links cannot be read", async () => {
    w.tables.discovery_places!.push(communityRow(SECOND, { name: "Ana's corner" }));
    stored(`place:${CORNER}`);
    const mend = breakLinks();
    const list = await get(COMMUNITY);
    mend();
    assert.ok(list.refusal.failedSources.includes("dismissed_place_links"));
    assert.deepEqual(ids(list), [TACO, SECOND].sort());
  });

  it("the bookmark of somebody else on a place of the map data is no pick, and hides none from the search for the twin", async () => {
    Object.assign(w.tables.places![0], { latitude: 25.77, longitude: -80.19 });
    w.tables.external_place_references = [{ provider: "osm", provider_place_id: "node/79", place_id: MUSEUM }];
    picks(communityRow(CORNER, { name: "Museum of Bread" }), communityRow(SECOND, { name: "Museum of Bread", city: "", osm_id: "node/79", source: "osm", status: "elsewhere" })); // no list asks for a row without a city; the made-up world does not look at the city, so the status keeps it out
    stored(`db/${MUSEUM}`);
    assert.ok(!ids(await get(COMMUNITY)).includes(CORNER));
    assert.deepEqual(ids(await get(LIST)), ["node/71", "node/72"]);
  });

  it("how far two rows of one place can be apart: farther for a beach or a park, and a hotel is not its bar", async () => {
    const left = (one: string, other: string, lat: number) => withoutSentAway(
      [{ id: "node/1", kind: "map" as const, name: "Ocean Beach", lat, lng: -80.19, family: familyOf(other) }],
      new Map([[CORNER, { kinds: new Set(["pick" as const]), spots: [{ name: "ocean beach", lat: 25.77, lng: -80.19, family: familyOf(null, one) }] }]]), (row) => row).length;
    const near = 25.7706, far = 25.7725, beyond = 25.7728; // 67, 278 and 311 meters
    for (const [one, other, at, stays] of [
      ["beaches", "Beach", far, 0], ["beaches", "Beach", beyond, 1], ["", "Beach", far, 0], ["beaches", "", far, 0],
      ["food", "Beach", far, 1], ["beaches", "Cafe", far, 1], ["park", "Beach", far, 1], ["", "", far, 1], ["food", "Cafe", far, 1], ["", "Beach", near, 0],
      ["hotel", "Bar", near, 1], ["food", "Hotel", near, 1], ["Cafe", "hostel", near, 1],
      ["food", "Beach", near, 0], ["beaches", "beach_resort", near, 0], ["beaches", "Restaurant", near, 0], ["food", "marketplace", near, 0], ["nightlife", "Restaurant", near, 0], ["hotel", "", near, 0], ["hostel", "Hotel", near, 0],
    ] as const) assert.equal(left(one, other, at), stays, `${one || "?"} and ${other || "?"} at ${at}`);
    mapData = [{ id: 78, name: "Bayfront Park", amenity: "park", lat: 25.7718, lon: -80.19 }] as any;
    picks(communityRow(CORNER, { name: "Bayfront Park", category: "places", primary_category: "places" }));
    w.tables.places = [];
    assert.deepEqual(ids(await get(listOf("places"))), ["node/78"], "precondition");
    stored(`place:${CORNER}`);
    assert.deepEqual(ids(await get(listOf("places"))), []);
    picks(communityRow(SECOND, { name: "Bayfront Park", category: "food" })); // a restaurant that is called like the park
    stored(`place:${SECOND}`);
    assert.deepEqual(ids(await get(listOf("places"))), ["node/78"]);
  });

  it("the free words of a traveler name no place on the map", async () => {
    w.tables.discovery_places!.push(communityRow(SECOND, { name: "My stand", tag: "osm:node/72" }));
    stored(`place:${SECOND}`);
    assert.deepEqual(ids(await get(LIST)), ALL);
    stored("node/72");
    assert.ok(ids(await get(LIST)).includes(`db/${SECOND}`));
  });

  it("and a new pick cannot carry such a tag at all", async () => {
    const tagged = async (tag: string) => {
      w.writes.length = 0;
      w.tables.discovery_places = [];
      await realFetch(`${base}/discovery/community`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ city: "Miami", name: "My stand", place_type: "traveler_pick", lat: 25.7, lng: -80.2, tag }) });
      return (w.writes.find((one) => one.table === "discovery_places" && one.op === "insert")?.payload as any)?.tag;
    };
    assert.equal(await tagged(" OSM:node/72 "), null);
    assert.equal(await tagged(" Quiet "), "Quiet");
  });
});

describe("D12 — the place page, a sign-in that cannot be checked, and what it costs", () => {
  it("the place page closes for the place itself and not for its twin, and leaves the list of Compass to Compass", async () => {
    const open = async () => (await readCompassPlace(VIEWER, TACO, new Set()))?.id ?? null;
    ownDismissal("node/71");
    stored(`place:${TACO}`);
    w.reads.length = 0;
    assert.equal(await open(), `db/${TACO}`);
    assert.ok(!w.reads.includes("compass_user_preferences"));
    ownDismissal(`db/${TACO}`);
    assert.equal(await open(), null);
    for (const unread of ["rank_events", "places"]) { // the dismissals, and the rules of moderation
      w.errorTables.clear(); w.errorTables.add(unread);
      assert.equal(await readCompassPlace(VIEWER, CORNER, new Set()), undefined, `${unread}: nobody can say`);
    }
  });

  it("the links between the ids could not be read: what was sent away by its own id is gone, and the answer says that it may not be whole", async () => {
    stored(`place:${TACO}`, `db/${CORNER}`);
    const mend = breakLinks();
    for (const path of [COUNTS, COMMUNITY]) {
      const { refusal } = await get(path);
      assert.equal(refusal?.coverage, "partial", path);
      assert.ok(refusal.failedSources.includes("dismissed_place_links"), path);
    }
    const list = await get(LIST);
    assert.ok(!ids(list).includes(`db/${CORNER}`));
    assert.equal(list.refusal.code, "dismissed_set_read_failed");
    assert.ok(list.refusal.failedSources.includes("dismissed_place_links"));
    assert.equal((await ask(`${COMMUNITY}&ids=${CORNER},${TACO}`)).status, 503);
    mend();
    const whole = await get(LIST); // a failure is not kept
    assert.equal(whole.refusal, undefined);
    assert.deepEqual(ids(whole), without("node/71", `db/${CORNER}`));
  });

  it("a read of the preferences that throws is a list that could not be read", async () => {
    const from = client.from;
    client.from = (table: string) => { if (table === "compass_user_preferences") throw new Error("gone"); return from(table); };
    const list = await get(LIST);
    assert.deepEqual(ids(list), ALL);
    assert.ok(list.refusal.failedSources.includes("compass_user_preferences"));
  });

  const unreachable = { message: "fetch failed", name: "AuthRetryableFetchError", status: 0 };
  for (const [how, answer, whole] of [
    ["the service does not answer", async () => ({ data: { user: null }, error: unreachable }), false],
    ["the lookup throws", async () => { throw new Error("socket hang up"); }, false],
    ["the token is refused", async () => ({ data: { user: null }, error: { message: "bad", name: "AuthApiError", status: 403, code: "bad_jwt" } }), true],
  ] as const) {
    it(`${how}: ${whole ? "somebody who is not signed in, as before" : "the lists say that they are not whole, and no pick of somebody they may have blocked is in them"}`, async () => {
      w.tables.profiles!.push({ id: SECOND, account_status: "active" });
      w.tables.discovery_places![0].submitted_by = SECOND;
      await say("hide_this", "node/72");
      const real = client.auth.getUser;
      client.auth.getUser = answer;
      try {
        const list = await get(LIST), again = await get(LIST), community = await get(COMMUNITY);
        assert.deepEqual([list, again].map((one) => one.meta.cacheLevel), ["miss", "L1"]);
        for (const one of [list, again]) assert.equal(ids(one).includes(`db/${CORNER}`), whole);
        assert.equal(ids(community).includes(CORNER), whole);
        for (const body of [list, again, community]) {
          assert.equal(body.refusal?.coverage, whole ? undefined : "partial");
          assert.equal(body.refusal?.class, whole ? undefined : "upstream_unavailable");
          assert.deepEqual(body.refusal?.failedSources, whole ? undefined : ["viewer"]);
        }
        assert.equal(list.refusal?.code, whole ? undefined : "discovery_viewer_unresolved");
        assert.equal(community.refusal?.code, whole ? undefined : "community_viewer_unresolved");
      } finally { client.auth.getUser = real; }
      assert.equal((await get(LIST)).refusal, undefined, "the next answer is whole again");
    });
  }

  it("the links are asked for once, and for nobody who sent nothing away", async () => {
    const links = () => w.reads.filter((table) => table === "external_place_references").length;
    const quiet = async () => { w.reads.length = 0; await get(LIST); return links(); };
    const plain = await quiet(); // the rules of moderation read the same table for the rows of the list
    assert.equal(await quiet(), plain);
    stored(`place:${TACO}`);
    assert.ok(await quiet() > plain);
    assert.equal(await quiet(), plain);
    stored(`place:${TACO}`, `place:${CORNER}`); // one more was sent away
    assert.ok(await quiet() > plain);
  });

  it("whose age cannot be asked sees no place for adults under \"open to me\"", async () => {
    mapData = [{ id: 76, name: "Night Owl", amenity: "nightclub" }, { id: 77, name: "Jazz Hall", amenity: "theatre" }];
    picks(communityRow(CORNER, { name: "Adults only", min_age: 21 }), communityRow(TACO, { name: "For all", min_age: null }));
    const asked = [`${listOf("nightlife")}&ageFilter=open_to_me`, `${COMMUNITY}&ageFilter=open_to_me`];
    const real = client.auth.getUser;
    client.auth.getUser = async () => ({ data: { user: null }, error: unreachable });
    try {
      assert.deepEqual(ids(await get(asked[0]!)).filter((id) => id.startsWith("node/")), ["node/77"]);
      assert.deepEqual(ids(await get(listOf("nightlife"))).filter((id) => id.startsWith("node/")), ["node/76", "node/77"], "without that wish nothing changes");
      const community = await get(asked[1]!);
      assert.deepEqual(ids(community), [TACO]);
      assert.equal(community.ageFilterMeta.callerDobMissing, false);
    } finally { client.auth.getUser = real; }
  });

  it("an answer that a limit of rows cut short is no answer", async () => {
    stored(`place:${TACO}`);
    const mend = breakLinks({ data: [], error: null, count: 1 });
    const list = await get(LIST);
    mend();
    assert.deepEqual(list.refusal?.failedSources, ["dismissed_place_links"]);
  });

  it("links that never come are given up after four seconds, by everybody who waits for them", async (t) => {
    let reads = 0;
    const query = { select: () => query, eq: () => query, in: () => { reads++; return new Promise(() => {}); } };
    const db = { from: () => query }, asked = () => whatWasSentAway(db, new Set(["node/1"]));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const waiting = Promise.all([asked(), asked()]), once = reads;
    t.mock.timers.tick(4_000);
    for (const { sentAway, degraded } of await waiting) { assert.equal(degraded, true); assert.ok(sentAway.has("node/1")); }
    assert.equal(reads, once);
    const again = asked();
    assert.ok(reads > once, "the next one asks anew");
    t.mock.timers.tick(4_000);
    await again;
  });

  it("a list of dismissals that hangs is a list that could not be read, after four seconds", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const hanging of ["rank_events", "compass_user_preferences"]) {
      const db = { from: (table: string) => {
        const answer = (): Promise<any> => (table === hanging ? new Promise(() => {}) : Promise.resolve({ data: table === "rank_events" ? [] : null, error: null }));
        const query: any = { select: () => query, eq: () => query, order: () => query, limit: answer, maybeSingle: answer };
        return query;
      } };
      const asked = lastingDismissals(db, "somebody");
      await new Promise(setImmediate);
      t.mock.timers.tick(4_000);
      assert.deepEqual((await asked).unread, [hanging]);
    }
  });

  it("what was found is kept for four minutes, and for a hundred lists", async () => {
    const real = Date.now;
    let now = real(), reads = 0;
    const db = { from: () => { const query = { select: () => query, eq: () => query, in: () => { reads++; return Promise.resolve({ data: [], error: null, count: 0 }); } }; return query; } };
    const asked = async (id: string) => { reads = 0; await whatWasSentAway(db, new Set([id])); return reads > 0; };
    Date.now = () => now;
    try {
      assert.equal(await asked("node/1"), true);
      assert.equal(await asked("node/1"), false);
      now += 4 * 60_000 + 1;
      assert.equal(await asked("node/1"), true);
      for (let i = 2; i <= 100; i++) await asked(`node/${i}`);
      assert.equal(await asked("node/1"), false);
      await asked("node/101");
      assert.equal(await asked("node/1"), true);
    } finally { Date.now = real; }
  });
});

/**
 * The small question a phone asks for the recommendation cards on its screen: may these stay?
 *
 * Asked every few seconds, so it must name what was withdrawn, must say "cannot tell" (503) and never "withdrawn" when a
 * rule could not be read, and must leave no receipt, impression or cache entry behind.
 *
 * Run: node --import tsx/esm --test src/test/cardsInViewRecheck.test.ts
 */
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import compassRouter from "../routes/compass.js";
import discoveryRouter from "../routes/discovery.js";
import { _clearTestClient, _setTestClient, _setTestServiceClient } from "../lib/http.js";
import { _setTestServiceClient as setLibServiceClient } from "../lib/supabase.js";
import { clearCompassProfileCache } from "../compass/CompassProfileService.js";
import { clearL1Cache } from "../compass/CompassCacheEngine.js";
import { invalidateFlagsCache } from "../compass/flags.js";

type Row = Record<string, any>;

const viewer = randomUUID();
const author = randomUUID();
const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const ids = { post: randomUUID(), event: randomUUID(), place: randomUUID(), gem: randomUUID() };
const cards = [`post/${ids.post}`, `event/${ids.event}`, `buddy/${author}`, `place/place:${ids.place}`, `hidden_gem/gem:${ids.gem}`];

let tables: Record<string, Row[]>;
let faults: Set<string>;
/** Only a read that names this column fails. */
let unreadableColumn: string | null;
let writes: string[];

function database(): SupabaseClient {
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    let columns = "";
    const answer = (single: boolean) => {
      if (faults.has(table) || (unreadableColumn && columns.includes(unreadableColumn))) return { data: null, error: { message: "not readable" }, count: 0 };
      const rows = structuredClone((tables[table] ?? []).filter((row) => tests.every((test) => test(row))));
      return { data: single ? rows[0] ?? null : rows, error: null, count: rows.length };
    };
    const builder: any = new Proxy({}, {
      get(_target, name: string) {
        if (name === "then") return (done: any, failed: any) => Promise.resolve(answer(false)).then(done, failed);
        if (name === "maybeSingle" || name === "single") return async () => answer(true);
        if (name === "select") return (asked = "") => { columns = String(asked); return builder; };
        if (name === "eq" || name === "is") return (column: string, value: unknown) => { tests.push((row) => row[column] === value); return builder; };
        if (name === "gte") return (column: string, value: string) => { tests.push((row) => row[column] >= value); return builder; };
        if (name === "in") return (column: string, values: unknown[]) => { tests.push((row) => values.includes(row[column])); return builder; };
        if (["insert", "upsert", "update", "delete"].includes(name)) return () => { writes.push(`${name} ${table}`); return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  return {
    from,
    rpc: async (name: string) => { writes.push(`rpc ${name}`); return { data: [], error: null }; },
    auth: { getUser: async () => ({ data: { user: { id: viewer } }, error: null }) },
  } as unknown as SupabaseClient;
}

async function get(router: unknown, path: string, params: Row, query: Row): Promise<{ status: number; body: Row }> {
  const layers = (router as { stack: Array<{ route?: { path: string; methods: Row; stack: Array<{ handle: RequestHandler }> } }> }).stack;
  const route = layers.find((layer) => layer.route?.path === path && layer.route.methods.get)?.route;
  assert.ok(route, `handler for ${path}`);
  const req = {
    method: "GET", path, params, query, headers: { authorization: "Bearer recheck-token" },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as Request;
  let status = 200;
  let body: Row | undefined;
  const res = {
    headersSent: false, locals: {},
    set() { return res; }, setHeader() { return res; }, vary() { return res; }, status(code: number) { status = code; return res; },
    json(value: Row) { body = value; return res; },
  } as unknown as Response;
  await route.stack.at(-1)!.handle(req, res, (error?: unknown) => { throw error ?? new Error("unexpected next()"); });
  assert.ok(body, "an answer");
  return { status, body };
}

const compass = (check: string) => get(compassRouter, "/compass/feed/section/:section", { section: "for_you" }, { check });
/** The list those cards came from, and the cards in it. */
const compassList = () => get(compassRouter, "/compass/feed/section/:section", { section: "for_you" }, {});
const cardsOf = (body: Row): string[] => body.sections.flatMap((one: Row) => one.items).map(({ item }: Row) => `${item.type}/${item.id}`);
const community = (asked: string) => get(discoveryRouter, "/discovery/community", {}, { city: "Lisbon", ids: asked });

beforeEach(() => {
  faults = new Set();
  unreadableColumn = null;
  writes = [];
  tables = {
    profiles: [
      { id: viewer, account_status: "active", user_account_states: [] },
      { id: author, account_status: "active", is_private: false, user_account_states: [] },
    ],
    feature_flags: [
      { flag: "COMPASS_ENABLED", enabled: true }, { flag: "COMPASS_FEED_ENABLED", enabled: true },
      { flag: "COMPASS_FALLBACK_MODE_ENABLED", enabled: false },
    ],
    posts: [{ id: ids.post, author_id: author, status: "active", visibility: "public", post_status: "published", category: "music", content: "A quiet evening",
      location_city: "Lisbon", location_country: "Portugal", location_privacy_mode: "none" }],
    events: [{ id: ids.event, host_id: author, state: "open", visibility: "public", starts_at: soon(), title: "Morning walk", category: "sports", tags: [], city: "Lisbon" }],
    rent_buddy_profiles: [{ user_id: author, status: "active", admin_status: "active", risk_hold: false, categories: ["museums"], city: "Lisbon" }],
    discovery_places: [{ id: ids.place, city: "Lisbon", name: "Cafe", category: "food", place_type: "traveler_pick", tag: null, submitted_by: author, status: "active",
      canonical_location_id: null, osm_id: null, profiles: { id: author, account_status: "active", user_account_states: [] } }],
    hidden_gems: [{ id: ids.gem, submitted_by: author, status: "active", sensitivity_level: "public", visibility: "public", moderation_status: "approved",
      name: "Hill", category: "nature", vibe_tags: [], price_range: null, city: "Lisbon", country: "Portugal", canonical_place_id: null }],
    user_location_state: [{ user_id: viewer, city: "Lisbon", country: "Portugal", source: "gps", permission_status: "granted" }],
    places: [], external_place_references: [], rank_events: [], trust_profiles: [],
  };
  clearL1Cache(); clearCompassProfileCache(); invalidateFlagsCache();
  const db = database();
  _setTestClient(db, true);
  setLibServiceClient(db as any);
  mock.method(globalThis, "fetch", async () => { throw new Error("no network in this test"); });
});

afterEach(() => {
  mock.restoreAll();
  _clearTestClient(); _setTestServiceClient(null); setLibServiceClient(null);
  clearL1Cache(); clearCompassProfileCache(); invalidateFlagsCache();
});

/** The place of these tests belongs to a canonical place in this state. */
function canonicalPlace(state: "visible" | "withheld"): void {
  const canonical = randomUUID();
  tables.discovery_places![0]!.canonical_location_id = canonical;
  tables.places = [{ id: canonical, moderation_status: state, merged_into_place_id: null }];
}

/** "Verified people only" and the stricter safety level read the authors: "refused" and "not readable" are two answers. */
function authorRules(all: string[], ask: () => Promise<{ status: number; body: Row }>): void {
  const verifiedOnly = () => { tables.compass_user_preferences = [{ user_id: viewer, min_trust_level: "verified" }]; };

  it("keeps what verified people gave for somebody who wants verified people only", async () => {
    verifiedOnly();
    tables.profiles![1]!.verified = true;
    const { status, body } = await ask();
    assert.equal(status, 200);
    assert.deepEqual(body.still, all);
  });

  it("leaves it out when they are not verified any more", async () => {
    verifiedOnly();
    const { status, body } = await ask();
    assert.equal(status, 200);
    assert.deepEqual(body.still, []);
  });

  it("cannot tell when the verification of the authors is not readable", async () => {
    verifiedOnly();
    tables.profiles![1]!.verified = true;
    unreadableColumn = "id_verified_at";
    const { status, body } = await ask();
    assert.equal(status, 503);
    assert.equal(body.still, undefined);
  });

  it("cannot tell when the trust scores of the authors are not readable", async () => {
    tables.compass_user_preferences = [{ user_id: viewer, safety_preference: "cautious" }];
    faults.add("trust_profiles");
    const { status, body } = await ask();
    assert.equal(status, 503);
    assert.equal(body.still, undefined);
  });
}

describe("Compass cards in view", () => {
  it("keeps every current card, in the order asked, and leaves nothing behind", async () => {
    const { status, body } = await compass(cards.join(","));
    assert.equal(status, 200);
    assert.deepEqual(body, { section: "for_you", still: cards });
    assert.deepEqual(writes, [], "no receipt, impression or cache entry");
  });

  /** Switches that an operator set. */
  const operator = (flags: Record<string, boolean>) => { tables.feature_flags!.push(...Object.entries(flags).map(([flag, enabled]) => ({ flag, enabled }))); };
  const [post, event, , place, gem] = cards as [string, string, string, string, string];

  const withdrawals: Array<[string, string | string[], () => void]> = [
    ["a deleted post", cards[0]!, () => { tables.posts = []; }],
    ["a post made private", cards[0]!, () => { tables.posts![0]!.visibility = "private"; }],
    ["a post of an account that became private", cards[0]!, () => { tables.profiles![1]!.is_private = true; }],
    ["a cancelled event", cards[1]!, () => { tables.events![0]!.state = "cancelled"; }],
    ["an event that began", cards[1]!, () => { tables.events![0]!.starts_at = new Date(Date.now() - 1_000).toISOString(); }],
    ["a stopped Buddy offer", cards[2]!, () => { tables.rent_buddy_profiles![0]!.risk_hold = true; }],
    ["a removed place", cards[3]!, () => { tables.discovery_places![0]!.status = "hidden"; }],
    ["a gem that became sensitive", cards[4]!, () => { tables.hidden_gems![0]!.sensitivity_level = "protected"; }],
    ["a card the viewer hid on another device", cards[3]!, () => {
      tables.compass_user_preferences = [{ user_id: viewer, ignored_item_ids: [`place:${ids.place}`] }]; }],
    ["a place of a category the viewer hid on another device", cards[3]!, () => {
      tables.compass_user_preferences = [{ user_id: viewer, hidden_categories: ["food"] }]; }],
    ["a post with a topic the viewer muted on another device", cards[0]!, () => {
      tables.posts![0]!.content = "Late #karaoke";
      tables.compass_user_preferences = [{ user_id: viewer, muted_hashtags: ["karaoke"] }]; }],
    ["a post when an operator stopped posts for safety", cards[0]!, () => operator({ COMPASS_POST_SAFETY_BLOCK: true })],
    ["an event when an operator switched events off", cards[1]!, () => operator({ COMPASS_EVENT_ENABLED: false })],
    ["what names a country outside the launch control", [post, gem], () => operator({ COMPASS_LAUNCH_CONTROL_ENABLED: true, COMPASS_COUNTRY_SPAIN_ENABLED: true })],
    ["what names a country that is switched off", [post, gem], () => operator({ COMPASS_COUNTRY_LAUNCH_REQUIRED: true, COMPASS_COUNTRY_PORTUGAL_ENABLED: false })],
    ["what names a city that is switched off", [post, event, place, gem], () => operator({ COMPASS_CITY_LAUNCH_REQUIRED: true, COMPASS_CITY_LISBON_ENABLED: false })],
  ];
  for (const [name, card, withdraw] of withdrawals) {
    it(`leaves out ${name}, and only that, and so does the list`, async () => {
      assert.deepEqual(cardsOf((await compassList()).body).sort(), [...cards].sort());
      withdraw();
      invalidateFlagsCache();
      const rest = cards.filter((one) => ![card].flat().includes(one));
      const { status, body } = await compass(cards.join(","));
      assert.equal(status, 200);
      assert.deepEqual(body.still, rest);
      assert.deepEqual(cardsOf((await compassList()).body).sort(), [...rest].sort(), "a card that left must not come back with the next read of the list");
    });
  }

  for (const [name, flags] of [
    ["no launch rule is switched on", { COMPASS_COUNTRY_PORTUGAL_ENABLED: false, COMPASS_CITY_LISBON_ENABLED: false }],
    ["the country and the city are launched", { COMPASS_LAUNCH_CONTROL_ENABLED: true, COMPASS_COUNTRY_LAUNCH_REQUIRED: true, COMPASS_CITY_LAUNCH_REQUIRED: true,
      COMPASS_COUNTRY_PORTUGAL_ENABLED: true, COMPASS_CITY_LISBON_ENABLED: true }],
    ["the country and the city have no switch, which only the launch control takes for off", { COMPASS_COUNTRY_LAUNCH_REQUIRED: true, COMPASS_CITY_LAUNCH_REQUIRED: true }],
  ] as const) {
    it(`keeps every card, as the list does, when ${name}`, async () => {
      operator(flags);
      assert.deepEqual((await compass(cards.join(","))).body.still, cards);
      assert.deepEqual(cardsOf((await compassList()).body).sort(), [...cards].sort());
    });
  }

  it("does not judge a post by a place that its author hides, as the list does not", async () => {
    tables.posts![0]!.location_privacy_mode = "hidden";
    operator({ COMPASS_LAUNCH_CONTROL_ENABLED: true, COMPASS_CITY_LAUNCH_REQUIRED: true, COMPASS_CITY_LISBON_ENABLED: false });
    assert.deepEqual((await compass(post)).body.still, [post]);
    assert.deepEqual(cardsOf((await compassList()).body).includes(post), true);
  });

  it("leaves out everything of somebody who blocked the viewer", async () => {
    tables.blocks = [{ blocker_id: author, blocked_id: viewer }];
    assert.deepEqual((await compass(cards.join(","))).body.still, []);
  });

  for (const table of ["posts", "events", "rent_buddy_profiles", "discovery_places", "hidden_gems", "blocks", "user_mutes", "compass_settings",
    "compass_recent_context", "compass_user_preferences", "feature_flags"]) {
    it(`says that it cannot tell when ${table} is not readable`, async () => {
      faults.add(table);
      const { status, body } = await compass(cards.join(","));
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
      assert.equal(body.compassEnabled, undefined, "the phone takes that as switched off and reads its whole list again");
    });
  }

  it("says that Compass is off when that was read", async () => {
    tables.feature_flags = [];
    const { status, body } = await compass(cards.join(","));
    assert.equal(status, 200);
    assert.equal(body.compassEnabled, false);
  });

  it("changes nothing for a list while the switches cannot be read", async () => {
    faults.add("feature_flags");
    const { status, body } = await get(compassRouter, "/compass/feed/section/:section", { section: "for_you" }, {});
    assert.equal(status, 200);
    assert.equal(body.compassEnabled, false);
  });

  authorRules(cards, () => compass(cards.join(",")));

  it("refuses what is not a short list of cards", async () => {
    for (const asked of ["", "post/not-an-id", `place/${ids.place}`, `trip/${ids.post}`,
      Array.from({ length: 41 }, () => `post/${randomUUID()}`).join(",")]) {
      assert.equal((await compass(asked)).status, 400, asked.slice(0, 40));
    }
  });
});

describe("community cards in view on Discovery", () => {
  const other = randomUUID();

  it("names the places that may stay and leaves nothing behind", async () => {
    const { status, body } = await community(`${ids.place},${other}`);
    assert.equal(status, 200);
    assert.deepEqual(body, { city: "Lisbon", still: [ids.place] });
    assert.deepEqual(writes, []);
  });

  const withdrawals: Array<[string, () => void]> = [
    ["a removed place", () => { tables.discovery_places![0]!.status = "hidden"; }],
    ["a place of somebody the viewer blocked", () => { tables.blocks = [{ blocker_id: viewer, blocked_id: author }]; }],
    ["a place of a closed account", () => { tables.discovery_places![0]!.profiles.account_status = "deleted"; }],
    ["a place whose canonical place a moderator withheld", () => { canonicalPlace("withheld"); }],
    ["a place the viewer dismissed on another device", () => {
      tables.rank_events = [{ user_id: viewer, surface: "discovery", outcome: "dismiss", item_id: `db/${ids.place}` }]; }],
  ];
  const list = () => get(discoveryRouter, "/discovery/community", {}, { city: "Lisbon" });
  for (const [name, withdraw] of withdrawals) {
    it(`leaves out ${name}, and so does the list`, async () => {
      assert.deepEqual((await list()).body.items.map((item: Row) => item.id), [ids.place]);
      withdraw();
      const { status, body } = await community(ids.place);
      assert.equal(status, 200);
      assert.deepEqual(body.still, []);
      assert.deepEqual((await list()).body.items, [], "a card that left must not come back with the next read of the list");
    });
  }

  it("keeps a place whose canonical place is visible, and one that somebody else dismissed", async () => {
    canonicalPlace("visible");
    tables.rank_events = [{ user_id: author, surface: "discovery", outcome: "dismiss", item_id: `db/${ids.place}` }];
    assert.deepEqual((await community(ids.place)).body.still, [ids.place]);
    assert.equal((await list()).body.total, 1);
  });

  authorRules([ids.place], () => community(ids.place));

  it("cannot tell when it is not known who asks", async () => {
    const unknown = database();
    unknown.auth.getUser = (async () => ({ data: { user: null }, error: { message: "sign-in service unavailable", status: 503 } })) as any;
    _setTestClient(unknown, true);
    setLibServiceClient(unknown as any);
    const { status, body } = await community(ids.place);
    assert.equal(status, 503);
    assert.equal(body.still, undefined);
  });

  for (const table of ["discovery_places", "blocks", "user_mutes", "compass_user_preferences", "places", "rank_events"]) {
    it(`says that it cannot tell when ${table} is not readable`, async () => {
      faults.add(table);
      const { status, body } = await community(ids.place);
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
    });
  }

  it("refuses the list, and never calls it empty, while a moderator's decision cannot be read", async () => {
    faults.add("places");
    const { body } = await list();
    assert.deepEqual(body.items, []);
    assert.equal(body.refusal?.coverage, "nothing");
  });

  it("refuses what is not a short list of ids", async () => {
    for (const asked of ["", "osm-1", Array.from({ length: 41 }, () => randomUUID()).join(",")]) {
      assert.equal((await community(asked)).status, 400, asked.slice(0, 40));
    }
  });
});

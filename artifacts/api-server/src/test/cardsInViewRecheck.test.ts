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
import outputKindsRouter from "../routes/discoveryOutputKinds.js";
import { _clearEventPostsCache } from "../lib/eventPostsDiscovery.js";
import { _clearTestClient, _setTestClient, _setTestServiceClient } from "../lib/http.js";
import { _setTestServiceClient as setLibServiceClient } from "../lib/supabase.js";
import compassHomeRouter, { _clearCompassHomeCache, _setTestHourUtc, buildCompassHomeProjection } from "../routes/compassHome.js";
import { buildFrontLoadPayload } from "../compass/CompassFrontLoadEngine.js";
import { clearCompassProfileCache, getCompassProfile } from "../compass/CompassProfileService.js";
import { clearL1Cache } from "../compass/CompassCacheEngine.js";
import { currentCompassSources } from "../compass/CompassItemHydrator.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { _resetRateLimit } from "../lib/rateLimit.js";

type Row = Record<string, any>;

const viewer = randomUUID();
const author = randomUUID();
const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const ids = { post: randomUUID(), event: randomUUID(), place: randomUUID(), gem: randomUUID() };
const cards = [`post/${ids.post}`, `event/${ids.event}`, `buddy/${author}`, `place/place:${ids.place}`, `hidden_gem/gem:${ids.gem}`];

let tables: Record<string, Row[]>;
let faults: Set<string>;
/** Tables of which only a read of many rows by their ids fails, not the viewer's own row. */
let faultyBatches: Set<string>;
/** Only a read that names this column fails. */
let unreadableColumn: string | null;
let writes: string[];
/** The table of every read, one entry for each. */
let reads: string[];

function database(): SupabaseClient {
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    const named: unknown[] = []; // a fault can name one row: "table:value"
    let columns = "", batch = false, part: [number, number?] = [0];
    const answer = (single: boolean) => {
      reads.push(table);
      if (faults.has(table) || named.some((value) => faults.has(`${table}:${value}`)) || (batch && faultyBatches.has(table)) || (unreadableColumn && columns.includes(unreadableColumn))) return { data: null, error: { message: "not readable" }, count: 0 };
      const rows = structuredClone((tables[table] ?? []).filter((row) => tests.every((test) => test(row))).slice(...part));
      return { data: single ? rows[0] ?? null : rows, error: null, count: rows.length };
    };
    const builder: any = new Proxy({}, {
      get(_target, name: string) {
        if (name === "then") return (done: any, failed: any) => Promise.resolve(answer(false)).then(done, failed);
        if (name === "maybeSingle" || name === "single") return async () => answer(true);
        if (name === "select") return (asked = "") => { columns = String(asked); return builder; };
        if (name === "eq" || name === "is") return (column: string, value: unknown) => { named.push(value); tests.push((row) => row[column] === value); return builder; };
        if (name === "neq") return (column: string, value: unknown) => { tests.push((row) => row[column] !== value); return builder; };
        if (name === "not") return (column: string, how: string, value: unknown) => { tests.push((row) => how === "in" ? !String(value).includes(`"${row[column]}"`) : how !== "is" || row[column] !== value); return builder; };
        if (name === "gte") return (column: string, value: string) => { tests.push((row) => row[column] >= value); return builder; };
        if (name === "in") return (column: string, values: unknown[]) => { batch = true; tests.push((row) => values.includes(row[column])); return builder; };
        if (name === "limit") return (most: number) => { part = [0, most]; return builder; };
        if (name === "range") return (from: number, to: number) => { part = [from, to + 1]; return builder; };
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

/** With something `sent` it is a POST. */
async function get(router: unknown, path: string, params: Row, query: Row, sent?: Row): Promise<{ status: number; body: Row }> {
  const method = sent ? "post" : "get";
  const layers = (router as { stack: Array<{ route?: { path: string; methods: Row; stack: Array<{ handle: RequestHandler }> } }> }).stack;
  const route = layers.find((layer) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `handler for ${path}`);
  const req = {
    method: method.toUpperCase(), path, params, query, body: sent, headers: { authorization: "Bearer recheck-token" }, on() { return req; },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as Request;
  let status = 200;
  let body: Row | undefined;
  const res = {
    headersSent: false, locals: {}, on() { return res; }, once() { return res; }, off() { return res; },
    set() { return res; }, setHeader() { return res; }, vary() { return res; }, status(code: number) { status = code; return res; },
    json(value: Row) { body = value; return res; },
  } as unknown as Response;
  await route.stack.at(-1)!.handle(req, res, (error?: unknown) => { throw error ?? new Error("unexpected next()"); });
  for (let turn = 0; !body && turn < 1_000; turn++) await new Promise((done) => setImmediate(done)); // asyncHandler hands back no promise to wait for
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
  faultyBatches = new Set();
  unreadableColumn = null;
  writes = []; reads = [];
  tables = {
    profiles: [
      { id: viewer, account_status: "active", user_account_states: [] },
      { id: author, account_status: "active", is_private: false, user_account_states: [] },
    ],
    feature_flags: [
      { flag: "COMPASS_ENABLED", enabled: true }, { flag: "COMPASS_FEED_ENABLED", enabled: true },
      { flag: "COMPASS_FALLBACK_MODE_ENABLED", enabled: false }, { flag: "rent_buddy_enabled", enabled: true },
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
    ["the offer of a Buddy whom an administrator closed", cards[2]!, () => { tables.rent_buddy_user_limits = [{ user_id: author, rent_buddy_disabled: false, buddy_disabled: true }]; }],
    ["the offer of a Buddy who is under 18 by the date of birth", cards[2]!, () => { tables.profiles![1]!.date_of_birth = soon().replace(/^\d+/, (year) => String(Number(year) - 15)).slice(0, 10); }],
    ["a Buddy offer when Rent a Buddy was switched off", cards[2]!, () => { tables.feature_flags = tables.feature_flags!.filter((one) => one.flag !== "rent_buddy_enabled"); }],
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

  for (const table of ["posts", "events", "rent_buddy_profiles", "rent_buddy_user_limits", "discovery_places", "hidden_gems", "blocks", "user_mutes", "compass_settings",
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

/** Asked of the list as it is kept, of a list built afresh, and of the cards on a screen. */
describe("the Compass list and its cards in view, by whose they are and what a moderator holds", () => {
  const [post, event, buddy, place, gem] = cards as [string, string, string, string, string];
  const other = randomUUID();
  const listed = async () => cardsOf((await compassList()).body).sort();
  const without = (...gone: string[]) => cards.filter((one) => !gone.includes(one)).sort();
  async function everywhere(expected: string[], asked: string[] = cards): Promise<void> {
    const { status, body } = await compass(asked.join(","));
    assert.equal(status, 200);
    assert.deepEqual([...body.still].sort(), expected, "the cards in view");
    assert.deepEqual(await listed(), expected, "the list, which may have been kept");
    clearL1Cache();
    assert.deepEqual(await listed(), expected, "a list built afresh");
  }

  /** This card is of `other` and everything else is not. */
  const givenByOther: Array<[string, () => string]> = [
    ["a post", () => { tables.posts![0]!.author_id = other; return post; }],
    ["an event", () => { tables.events![0]!.host_id = other; return event; }],
    ["a Buddy offer", () => { tables.rent_buddy_profiles![0]!.user_id = other; return `buddy/${other}`; }],
    ["a place", () => { tables.discovery_places![0]!.submitted_by = other; return place; }],
    ["a gem", () => { tables.hidden_gems![0]!.submitted_by = other; return gem; }],
  ];
  const closings: Array<[string, Row]> = [
    ["banned", { user_account_states: [{ state: "banned", expires_at: null }] }],
    ["suspended", { user_account_states: [{ state: "suspended", expires_at: "2999-01-01T00:00:00.000Z" }] }],
    ["deactivated", { account_status: "deactivated" }],
    ["being deleted", { account_status: "pending_deletion" }],
  ];
  for (const [what, give] of givenByOther) for (const [how, closed] of closings) {
    it(`leaves out ${what} of somebody whose account is ${how}, and only that`, async () => {
      const card = give();
      const all = cards.map((one) => (one === buddy && card.startsWith("buddy/") ? card : one));
      const account: Row = { id: other, account_status: "active", is_private: false, user_account_states: [] };
      tables.profiles!.push(account);
      await everywhere([...all].sort(), all);
      Object.assign(account, closed);
      await everywhere(all.filter((one) => one !== card).sort(), all);
    });
  }

  it("shows them again when the ban has ended", async () => {
    tables.profiles![1]!.user_account_states = [{ state: "banned", expires_at: "2020-01-01T00:00:00.000Z" }];
    await everywhere(without());
  });

  it("leaves out a place that a moderator withheld, by its canonical place or under its own id", async () => {
    canonicalPlace("visible");
    await everywhere(without());
    canonicalPlace("withheld");
    await everywhere(without(place));
    tables.discovery_places![0]!.canonical_location_id = null;
    tables.places = [{ id: ids.place, moderation_status: "withheld", merged_into_place_id: null }];
    await everywhere(without(place));
  });

  it("leaves out a gem whose place a moderator withheld, however the gem spells that id", async () => {
    const canonical = randomUUID();
    for (const spelled of [canonical, canonical.replace(/-/g, "").toUpperCase()]) {
      clearL1Cache(); // a kept list gets back what was allowed again only when it is built afresh
      tables.hidden_gems![0]!.canonical_place_id = spelled;
      tables.places = [{ id: canonical, moderation_status: "visible", merged_into_place_id: null }];
      await everywhere(without());
      tables.places[0]!.moderation_status = "withheld";
      await everywhere(without(gem));
    }
  });

  it("does not call the list empty, nor a card withdrawn, when the accounts cannot be read", async () => {
    faultyBatches.add("profiles");
    for (const { status, body } of [await compassList(), await compass(cards.join(","))]) {
      assert.equal(status, 503);
      assert.equal(body.sections ?? body.still, undefined);
    }
  });

  it("says that the list is not whole when a hold cannot be read, and does not keep it", async () => {
    faults.add("places");
    assert.equal((await compass(cards.join(","))).status, 503);
    const { status, body } = await compassList();
    assert.equal(status, 200);
    assert.deepEqual(cardsOf(body).sort(), without(place));
    assert.deepEqual(body.unreadSources, ["place_holds"]);
    faults.clear();
    const whole = await compassList();
    assert.deepEqual(cardsOf(whole.body).sort(), without());
    assert.equal(whole.body.unreadSources, undefined);
  });

  it("says so when it cannot be read whom Compass may suggest", async () => {
    faultyBatches.add("compass_user_preferences");
    const { status, body } = await compassList();
    assert.equal(status, 200);
    assert.deepEqual(cardsOf(body).sort(), without(event, buddy));
    assert.deepEqual(body.unreadSources, ["choices_of_others"]);
  });

  it("says so, and keeps no such list, when the switch of Rent a Buddy cannot be read", async () => {
    const unreadSwitch = "feature_flags:rent_buddy_enabled";
    faults.add(unreadSwitch);
    for (const ask of [compassList, () => get(compassRouter, "/compass/feed", {}, {})]) {
      const { status, body } = await ask();
      assert.equal(status, 200);
      assert.deepEqual([...new Set(cardsOf(body))].sort(), without(buddy));
      assert.deepEqual(body.unreadSources, ["choices_of_others"]);
    }
    const byThemselves = () => get(compassRouter, "/compass/recommendations", {}, { surface: "buddy", city: "Lisbon" });
    tables.rent_buddy_profiles![0]!.verified = true;
    assert.deepEqual([(await byThemselves()).status, (await byThemselves()).body.recommendations], [503, undefined]);
    faults.clear();
    const whole = await compassList();
    assert.deepEqual(cardsOf(whole.body).sort(), without(), "the list without the Buddy was not kept");
    assert.equal(whole.body.unreadSources, undefined);
    assert.equal((await byThemselves()).body.recommendations.length, 1);

    clearL1Cache();
    for (const table of ["posts", "events", "discovery_places", "hidden_gems"]) tables[table] = [];
    faults.add(unreadSwitch);
    assert.equal((await compassList()).status, 503, "nothing is left, and that is not known to be all");
    faults.clear();
    tables.feature_flags = tables.feature_flags!.filter((one) => one.flag !== "rent_buddy_enabled");
    const off = await compassList();
    assert.deepEqual([off.status, cardsOf(off.body), off.body.unreadSources], [200, [], undefined], "switched off is an answer");
  });

  const sources: Array<[string, string, string]> = [
    ["posts", "posts", post], ["events", "events", event], ["rent_buddy_profiles", "buddies", buddy], ["discovery_places", "places", place], ["hidden_gems", "hidden_gems", gem],
  ];
  for (const [table, named, card] of sources) {
    it(`does not call the list empty or whole when ${table} cannot be read`, async () => {
      faults.add(table);
      const { status, body } = await compassList();
      assert.equal(status, 200);
      assert.deepEqual(cardsOf(body).sort(), without(card));
      assert.deepEqual(body.unreadSources, [named]);
      for (const [one] of sources) if (one !== table) tables[one] = [];
      assert.equal((await compassList()).status, 503, "nothing is left, and that is not known to be all");
    });
  }

  for (const [what, prepare] of [
    ["the trust scores that a choice asks for", () => {
      tables.compass_user_preferences = [{ user_id: viewer, safety_preference: "cautious" }]; faults.add("trust_profiles"); }],
    ["the verification that a choice asks for", () => {
      tables.compass_user_preferences = [{ user_id: viewer, min_trust_level: "verified" }]; tables.profiles![1]!.verified = true; unreadableColumn = "id_verified_at"; }],
  ] as const) {
    it(`does not call the list empty when it is ${what} that cannot be read`, async () => {
      prepare();
      assert.equal((await compassList()).status, 503);
    });
  }

  it("does not call the list empty when only the read of the switches for the gates fails", async () => {
    await compass(post); // the switches are read, and kept for the question whether Compass is on
    faults.add("feature_flags");
    assert.equal((await compassList()).status, 503);
  });

  const feed = () => get(compassRouter, "/compass/feed", {}, {});
  const preloaded = async () => (await buildFrontLoadPayload(database(), viewer, null, await getCompassProfile(database(), viewer))).tier1.find((one) => one.type === "first_feed_page")!.data;
  const nextMove = async () => (await buildCompassHomeProjection(database(), viewer, { localHour: 12 })).bestNextMove;

  it("holds for the whole feed, the page that is loaded ahead and the next move on the home page as well", async () => {
    assert.ok([...new Set(cardsOf((await feed()).body))].includes(event));
    assert.ok(cardsOf(await preloaded() as Row).includes(event));
    assert.ok(await nextMove());
    tables.profiles![1]!.account_status = "deactivated";
    clearL1Cache();
    assert.deepEqual(cardsOf((await feed()).body), []);
    assert.deepEqual(cardsOf(await preloaded() as Row), []);
    assert.equal(await nextMove(), null);
  });

  it("and none of them says that there is nothing when the accounts cannot be read", async () => {
    faultyBatches.add("profiles");
    assert.equal((await feed()).status, 503);
    assert.equal(await preloaded(), null);
    assert.equal((await buildCompassHomeProjection(database(), viewer, { localHour: 12 })).sources.bestNextMove, "unavailable");
  });

  it("an empty list that was read is still an empty list", async () => {
    for (const [one] of sources) tables[one] = [];
    const { status, body } = await compassList();
    assert.equal(status, 200);
    assert.deepEqual(cardsOf(body), []);
    assert.equal(body.unreadSources, undefined);
  });
});

describe("Compass cards while the person has an active Safe Return session", () => {
  const [post, event, buddy, place, gem] = cards as [string, string, string, string, string];
  const listed = async () => cardsOf((await compassList()).body).sort();
  const session = (of: string, status: string) => ({ id: randomUUID(), user_id: of, status });
  /** Started on another device by way of another server: nobody tells what is kept here. */
  const start = () => { tables.safe_return_sessions = [session(viewer, "active")]; };

  it("takes the offers off the screen and out of the kept list, and a list built afresh has none either", async () => {
    assert.deepEqual(await listed(), [...cards].sort());
    start();
    const { status, body } = await compass(cards.join(","));
    assert.equal(status, 200);
    assert.deepEqual(body.still, [post], "the cards in view");
    assert.deepEqual(await listed(), [post], "the list that was kept, with the profile that was kept");
    clearL1Cache(); clearCompassProfileCache();
    assert.deepEqual(await listed(), [post], "a list built afresh");
    tables.safe_return_sessions = [session(viewer, "completed")];
    clearL1Cache();
    assert.deepEqual(await listed(), [...cards].sort(), "and all of it again when the session has ended");
  });

  it("keeps what is there for safety, by its category or its title, as the list does", async () => {
    tables.discovery_places![0]!.category = "pharmacy";
    tables.hidden_gems![0]!.name = "Hospital";
    tables.events![0]!.title = "Embassy visit";
    start();
    assert.deepEqual(await listed(), [post, event, place, gem].sort());
    assert.deepEqual((await compass(cards.join(","))).body.still, [post, event, place, gem]);
    assert.deepEqual(await listed(), [post, event, place, gem].sort(), "the kept list");
  });

  it("changes nothing for a session that ended or is somebody else's", async () => {
    tables.safe_return_sessions = [session(viewer, "completed"), session(author, "active")];
    assert.deepEqual((await compass(cards.join(","))).body.still, cards);
    assert.deepEqual(await listed(), [...cards].sort());
  });

  it("cannot tell while the sessions are not readable, but only for a card that they decide about", async () => {
    faults.add("safe_return_sessions");
    const { status, body } = await compass([post, buddy].join(","));
    assert.equal(status, 503);
    assert.equal(body.still, undefined);
    assert.deepEqual((await compass(post)).body.still, [post]);
  });

  it("does not send a kept list while the sessions are not readable", async () => {
    await compassList();
    tables.events!.push({ ...tables.events![0]!, id: randomUUID(), title: "Evening walk" });
    assert.equal((await listed()).length, cards.length, "the kept list, while the sessions are readable");
    faults.add("safe_return_sessions");
    assert.equal((await listed()).length, cards.length + 1, "a list built afresh, which that read never refuses");
  });

  it("holds for the short lists too, which are not refused either when the sessions are not readable", async () => {
    const passport = async () => (await get(compassRouter, "/compass/recommendations", {}, { surface: "passport" })).body.recommendations?.length;
    assert.equal(await passport(), 2);
    start();
    assert.equal(await passport(), 0);
    tables.safe_return_sessions = [];
    faults.add("safe_return_sessions");
    assert.equal(await passport(), 2);
  });
});

describe("the events and Buddies that the app loads ahead, by whose they are", () => {
  beforeEach(() => {
    tables.buddy_profiles = [{ user_id: author, display_name: "Rui", tagline: "Old town walks", status: "active", verified: true, average_rating: 5, city: "Lisbon", categories: ["museums"] }];
  });
  const previews = async () => {
    const { tier2 } = await buildFrontLoadPayload(database(), viewer, null, await getCompassProfile(database(), viewer));
    return tier2.filter((one) => ["top_events", "top_buddies"].includes(one.type)).map(({ type, data }) => ({ type, data }));
  };
  const shown = async () => Object.fromEntries((await previews()).map(({ type, data }) => [type, data && (data as Row[]).map((row) => row.id ?? row.user_id)]));
  const both = { top_events: [ids.event], top_buddies: [author] };

  for (const [what, over] of [["deactivated", { account_status: "deactivated" }], ["banned", { user_account_states: [{ state: "banned", expires_at: null }] }]] as const) {
    it(`leaves out what somebody offers whose account is ${what}, and does not send a kept preview of it`, async () => {
      const kept = await previews();
      assert.deepEqual(await shown(), both);
      assert.equal(await currentCompassSources(database(), viewer, null, kept), true);
      Object.assign(tables.profiles![1]!, over);
      for (const one of kept) assert.equal(await currentCompassSources(database(), viewer, null, [one]), false, `the kept ${one.type}`);
      clearL1Cache();
      assert.deepEqual(await shown(), { top_events: [], top_buddies: [] });
    });
  }

  it("does not say that there is nothing when a source or the accounts cannot be read", async () => {
    faultyBatches.add("profiles");
    assert.deepEqual(await shown(), { top_events: null, top_buddies: null }, "the accounts");
    for (const [table, type] of [["events", "top_events"], ["buddy_profiles", "top_buddies"], ["rent_buddy_profiles", "top_buddies"]] as const) {
      faultyBatches.clear(); faults = new Set([table]); clearL1Cache();
      assert.deepEqual(await shown(), { ...both, [type]: null }, table);
    }
    faults = new Set(["compass_user_preferences"]); clearL1Cache();
    assert.deepEqual(await shown(), { top_events: null, top_buddies: null }, "the choices");
  });

  describe("while the person has an active Safe Return session", () => {
    const start = () => { tables.safe_return_sessions = [{ id: randomUUID(), user_id: viewer, status: "active" }]; };

    it("offers neither, as the list does not, and does not send a kept preview of them", async () => {
      const kept = await previews();
      assert.deepEqual(await shown(), both);
      start();
      for (const one of kept) assert.equal(await currentCompassSources(database(), viewer, null, [one]), false, `the kept ${one.type}`);
      clearL1Cache();
      assert.deepEqual(cardsOf((await compassList()).body), [cards[0]], "the list");
      assert.deepEqual(await shown(), { top_events: [], top_buddies: [] });
    });

    it("keeps an event that is there for safety, by its category or its title, and its kept preview", async () => {
      start();
      for (const over of [{ category: "medical" }, { title: "Embassy visit" }]) {
        tables.events![0] = { ...tables.events![0]!, category: "sports", title: "Morning walk", ...over };
        clearL1Cache();
        const now = await previews();
        assert.deepEqual(await shown(), { top_events: [ids.event], top_buddies: [] });
        assert.equal(await currentCompassSources(database(), viewer, null, now), true);
      }
    });

    it("does not say that there is nothing, nor offer them, when the sessions cannot be read", async () => {
      const kept = await previews();
      faults.add("safe_return_sessions");
      for (const one of kept) assert.equal(await currentCompassSources(database(), viewer, null, [one]), false, `the kept ${one.type}`);
      clearL1Cache();
      assert.deepEqual(await shown(), { top_events: null, top_buddies: null });
    });
  });

  it("does not keep a preview that lacks what could not be read", async () => {
    faultyBatches.add("profiles");
    assert.equal(await currentCompassSources(database(), viewer, null, await previews()), false);
  });

  it("says that there is nothing when that is so", async () => {
    tables.events = []; tables.buddy_profiles = [];
    assert.deepEqual(await shown(), { top_events: [], top_buddies: [] });
  });
});

describe("Compass Home, by whose its events and its next move are", () => {
  beforeEach(() => _clearCompassHomeCache());
  const home = async () => (await buildCompassHomeProjection(database(), viewer, { localHour: 20 }));
  const page = async () => (await get(compassHomeRouter, "/compass/home", {}, { tzOffsetMinutes: "0" })).body;
  const startingSoon = (body: Row) => ((body.startingSoon ?? []) as Row[]).map((one) => one.id);

  for (const [what, over] of [["deactivated", { account_status: "deactivated" }], ["banned", { user_account_states: [{ state: "banned", expires_at: null }] }]] as const) {
    it(`leaves out the events of somebody whose account is ${what}, tonight as well`, async () => {
      const before = await home();
      assert.deepEqual([startingSoon(before), before.tonightVibe?.events.map((one) => one.id)], [[ids.event], [ids.event]]);
      Object.assign(tables.profiles![1]!, over);
      const after = await home();
      assert.deepEqual([after.startingSoon, after.tonightVibe, after.sources.startingSoon, after.sources.tonightVibe], [null, null, "ok", "ok"]);
    });
  }

  it("says that the events could not be read when the accounts or the choices could not, and keeps no such answer", async () => {
    faultyBatches.add("profiles");
    const { startingSoon: events, tonightVibe, sources } = await home();
    assert.deepEqual([events, tonightVibe, sources.startingSoon, sources.tonightVibe], [null, null, "unavailable", "unavailable"], "the accounts");
    faultyBatches = new Set(["compass_user_preferences"]);
    assert.equal((await home()).sources.startingSoon, "unavailable", "what the hosts chose");
    faultyBatches.clear(); faults.add("compass_user_preferences");
    assert.equal((await home()).sources.startingSoon, "unavailable", "what the person chose");
  });

  it("does not send a kept page with the event of somebody whose account was closed since", async () => {
    tables.posts = []; tables.discovery_places = []; tables.hidden_gems = []; tables.rent_buddy_profiles = [];
    assert.deepEqual(startingSoon(await page()), [ids.event]);
    tables.profiles![1]!.account_status = "deactivated";
    assert.deepEqual(startingSoon(await page()), []);
  });

  // Another server took it: nothing tells this one, whose copies of the page and of the person's blocks are still there.
  for (const [what, withdraw] of [
    ["was cancelled", () => { tables.events![0]!.state = "cancelled"; }],
    ["was made private", () => { tables.events![0]!.visibility = "private"; }],
    ["is of somebody the person blocked", () => { tables.blocks = [{ blocker_id: viewer, blocked_id: author }]; }],
    ["is of somebody who blocked the person", () => { tables.blocks = [{ blocker_id: author, blocked_id: viewer }]; }],
    ["is of somebody the person muted", () => { tables.user_mutes = [{ muter_id: viewer, muted_id: author }]; }],
  ] as const) {
    it(`does not send a kept page with an event that ${what} since`, async () => {
      tables.posts = []; tables.discovery_places = []; tables.hidden_gems = []; tables.rent_buddy_profiles = [];
      assert.deepEqual(startingSoon(await page()), [ids.event]);
      withdraw();
      const { startingSoon: events, tonightVibe, bestNextMove } = await page();
      assert.deepEqual([events, tonightVibe, bestNextMove], [null, null, null]);
    });
  }

  it("does not offer an event that the person hid on another device, neither on the kept page nor on the one built in its place", async () => {
    for (const table of ["posts", "discovery_places", "hidden_gems", "rent_buddy_profiles"]) tables[table] = [];
    const other = randomUUID();
    tables.events!.push({ ...tables.events![0]!, id: other, title: "Evening walk" });
    _setTestHourUtc(20);
    try {
      assert.deepEqual(startingSoon(await page()).sort(), [ids.event, other].sort());
      tables.compass_user_preferences = [{ user_id: viewer, ignored_item_ids: [ids.event] }];
      const after = await page();
      assert.deepEqual([startingSoon(after), after.tonightVibe.events.map((one: Row) => one.id), after.bestNextMove.id], [[other], [other], other]);
      assert.equal(await page(), after, "the same page again, not refused and built at every request");
    } finally { _setTestHourUtc(null); }
  });

  describe("the people around", () => {
    const friend = randomUUID();
    const presence = () => tables.circle_presence![0]!;
    const around = async () => (await page()).circleActivity?.people as Row[] | undefined;
    beforeEach(() => {
      tables.profiles!.push({ id: friend, handle: "rui", account_status: "active", is_private: false, user_account_states: [] });
      tables.event_rsvps = [viewer, friend].map((user_id) => ({ event_id: ids.event, user_id, status: "going" }));
      tables.event_attendees = [viewer, friend].map((user_id) => ({ event_id: ids.event, user_id }));
      tables.circle_visibility_settings = [{ user_id: friend, global_enabled: true, visibility_mode: "approximate_area", is_paused: false, consent_version: "v1", consented_at: new Date().toISOString() }];
      tables.circle_presence = [{ user_id: friend, context_type: "event", context_id: ids.event, status: "active", status_label: "Looking for dinner", approximate_label: "Alfama", venue_label: null, checked_in: false,
        last_seen_at: new Date().toISOString(), expires_at: soon(), stale_after_secs: 1_800, is_stale: false }];
    });

    it("are on the kept page while nothing changed", async () => {
      const kept = await page();
      assert.deepEqual(kept.circleActivity.people.map((one: Row) => [one.label, one.context]), [["@rui", { type: "event", title: "<portava:ugc>Morning walk</portava:ugc>" }]]);
      assert.match(kept.circleActivity.people[0].statusLabel, /Looking for dinner/);
      assert.equal(await page(), kept);
    });

    // Each of them alone, by way of another server.
    const changes: Array<[string, () => void, (person: Row | undefined) => unknown, unknown]> = [
      ["took their status text back", () => { presence().status_label = null; }, (one) => one?.statusLabel, null],
      ["took their area back", () => { presence().approximate_label = null; }, (one) => one?.approximateArea, null],
      ["changed their handle", () => { tables.profiles!.at(-1)!.handle = "rui2"; }, (one) => one?.handle, "@rui2"],
      ["is with them at an event that has another name now", () => { tables.events![0]!.title = "Evening walk"; }, (one) => one?.context.title, "<portava:ugc>Evening walk</portava:ugc>"],
      ["pauses sharing", () => { tables.circle_visibility_settings![0]!.is_paused = true; }, (one) => one, undefined],
    ];
    for (const [what, change, said, expected] of changes) {
      it(`does not send a kept page when somebody ${what}`, async () => {
        assert.equal((await around())?.length, 1);
        change();
        assert.deepEqual(said((await around())?.[0]), expected);
      });
    }
  });

  it("keeps the page while nothing changed", async () => {
    const kept = await page();
    tables.events!.push({ ...tables.events![0]!, id: randomUUID(), title: "Another walk" });
    assert.deepEqual(await page(), kept);
  });

  /** One source at a time, so that its row is the next move. */
  for (const [table, type] of [["posts", "post"], ["rent_buddy_profiles", "buddy"], ["discovery_places", "place"], ["hidden_gems", "hidden_gem"], ["events", "event"]] as const) {
    it(`does not send a kept page with a next move that was withdrawn since: ${type}`, async () => {
      for (const other of ["posts", "events", "rent_buddy_profiles", "discovery_places", "hidden_gems"]) if (other !== table) tables[other] = [];
      assert.equal((await page()).bestNextMove?.type, type);
      tables.profiles![1]!.account_status = "deactivated";
      assert.equal((await page()).bestNextMove, null);
    });
  }

  it("sends the kept page while nothing changed", async () => {
    const first = await page();
    tables.events!.push({ ...tables.events![0]!, id: randomUUID(), title: "Evening walk" });
    assert.deepEqual(await page(), first);
    assert.equal(startingSoon(first).length, 1);
  });
});

/** Started on another device by way of another server: the page and the profile that are kept here are not told. */
describe("Compass Home while the person has an active Safe Return session", () => {
  beforeEach(() => { _clearCompassHomeCache(); _setTestHourUtc(20); });
  afterEach(() => _setTestHourUtc(null));
  const start = () => { tables.safe_return_sessions = [{ id: randomUUID(), user_id: viewer, status: "active" }]; };
  const page = async () => (await get(compassHomeRouter, "/compass/home", {}, { tzOffsetMinutes: "0" })).body;
  const offers = (body: Row) => [body.bestNextMove?.type ?? null, body.startingSoon?.map((one: Row) => one.id) ?? null, body.tonightVibe?.events.map((one: Row) => one.id) ?? null];
  const answered = ({ sources }: Row) => [sources.bestNextMove, sources.startingSoon, sources.tonightVibe];
  const only = (...kept: string[]) => { for (const table of ["posts", "events", "rent_buddy_profiles", "discovery_places", "hidden_gems"]) if (!kept.includes(table)) tables[table] = []; };

  for (const [table, type] of [["rent_buddy_profiles", "buddy"], ["discovery_places", "place"], ["hidden_gems", "hidden_gem"], ["events", "event"]] as const) {
    it(`takes the next move off the kept page and off the one built in its place, which is then kept: ${type}`, async () => {
      only(table);
      assert.equal((await page()).bestNextMove?.type, type);
      start();
      const during = await page();
      assert.deepEqual([during.bestNextMove, during.sources.bestNextMove], [null, "ok"]);
      assert.equal(await page(), during, "the same page again, not refused and built at every request");
    });
  }

  it("takes the events of the next hours and of tonight away as well, also when the next move may stay", async () => {
    only("posts", "events");
    tables.feature_flags!.push({ flag: "COMPASS_EVENT_ENABLED", enabled: false });
    assert.deepEqual(offers(await page()), ["post", [ids.event], [ids.event]]);
    start();
    const during = await page();
    assert.deepEqual([offers(during), answered(during)], [["post", null, null], ["ok", "ok", "ok"]]);
    assert.equal(await page(), during);
  });

  it("keeps what is there for safety, and the page with it", async () => {
    only("events");
    tables.events![0]!.title = "Embassy visit";
    start();
    const during = await page();
    assert.deepEqual(offers(during), ["event", [ids.event], [ids.event]]);
    assert.equal(await page(), during);
  });

  it("offers them again when the session has ended", async () => {
    only("events"); start();
    const home = () => buildCompassHomeProjection(database(), viewer, { localHour: 20 });
    assert.deepEqual(offers(await home()), [null, null, null]);
    tables.safe_return_sessions = [];
    assert.deepEqual(offers(await home()), ["event", [ids.event], [ids.event]]);
  });

  it("does not take a state that cannot be read for no session: it says what is missing and keeps no such page", async () => {
    only("events");
    await page();
    faults.add("safe_return_sessions");
    const unread = await page();
    assert.deepEqual([offers(unread), answered(unread)], [[null, null, null], ["unavailable", "unavailable", "unavailable"]]);
    faults.clear();
    assert.deepEqual(offers(await page()), ["event", [ids.event], [ids.event]]);
  });

  it("but still gives what holds either way", async () => {
    only("posts");
    faults.add("safe_return_sessions");
    const { bestNextMove, sources } = await page();
    assert.deepEqual([bestNextMove?.type, sources.bestNextMove, sources.startingSoon, sources.tonightVibe], ["post", "ok", "ok", "ok"]);
  });
});

describe("the event searches of the assistant and the Buddies on their own page, by whose they are", () => {
  const search = async (tool: string, args: Row = {}) => (await executeCompassTool(database(), viewer, await getCompassProfile(database(), viewer), tool, args)) as Row;
  const buddies = () => get(compassRouter, "/compass/recommendations", {}, { surface: "buddy", city: "Lisbon" });
  const asked = {
    search_events: () => search("search_events"),
    get_group_recommendation: () => search("get_group_recommendation", { circleName: "Crew", kind: "events" }),
  };
  beforeEach(() => {
    tables.circles = [{ id: randomUUID(), name: "Crew", owner_id: viewer }];
    Object.assign(tables.rent_buddy_profiles![0]!, { id: randomUUID(), verified: true, display_name: "Rui" });
  });

  for (const [tool, ask] of Object.entries(asked)) {
    for (const [what, over] of [["deactivated", { account_status: "deactivated" }], ["banned", { user_account_states: [{ state: "banned", expires_at: null }] }]] as const) {
      it(`${tool} leaves out the event of somebody whose account is ${what}`, async () => {
        assert.deepEqual((await ask()).candidates.map((one: Row) => one.id), [ids.event]);
        Object.assign(tables.profiles![1]!, over);
        const { candidates, info } = await ask();
        assert.deepEqual(candidates, []);
        assert.doesNotMatch(String(info), /There are matches|unavailable/, "it is no choice of the person, and nothing failed");
      });
    }

    it(`${tool} does not say that there is no event when the accounts or the choices of the hosts cannot be read`, async () => {
      assert.equal((await ask()).candidates.length, 1);
      faultyBatches.add("compass_user_preferences");
      const { candidates, info } = await ask();
      assert.deepEqual(candidates, []);
      assert.match(String(info), /unavailable/, "the choices");
      faultyBatches.clear();
      unreadableColumn = "user_account_states"; // the group reads its members from the same table, without this
      const without = await ask();
      assert.deepEqual(without.candidates, []);
      assert.match(String(without.info), /unavailable/, "the accounts");
    });
  }

  it("the Buddy page leaves out somebody whose account is closed or banned", async () => {
    assert.deepEqual((await buddies()).body.recommendations.map((one: Row) => one.data.userId), [author]);
    tables.profiles![1]!.account_status = "deactivated";
    assert.deepEqual((await buddies()).body.recommendations, []);
    Object.assign(tables.profiles![1]!, { account_status: "active", user_account_states: [{ state: "banned", expires_at: null }] });
    assert.deepEqual((await buddies()).body.recommendations, []);
  });

  for (const table of ["rent_buddy_profiles", "profiles", "compass_user_preferences"]) {
    it(`the Buddy page does not say that there is nobody when it cannot read ${table}`, async () => {
      if (table === "rent_buddy_profiles") faults.add(table); else faultyBatches.add(table);
      const { status, body } = await buddies();
      assert.equal(status, 503);
      assert.equal(body.recommendations, undefined);
    });
  }

  it("says that there is nobody and nothing when that is so", async () => {
    tables.events = []; tables.rent_buddy_profiles = [];
    for (const ask of Object.values(asked)) assert.deepEqual((await ask()).candidates, []);
    const { status, body } = await buddies();
    assert.deepEqual([status, body.recommendations], [200, []]);
  });
});

describe("the short event lists when one closed account has the first events of a town", () => {
  const banned = randomUUID();
  /** This many events of the banned account, all of them before the one that is open. */
  const before = (many: number) => {
    tables.profiles!.push({ id: banned, account_status: "active", user_account_states: [{ state: "banned", expires_at: null }] });
    tables.events!.unshift(...Array.from({ length: many }, () => ({ ...tables.events![0]!, id: randomUUID(), host_id: banned })));
  };
  const idsOf = (rows: Row[] | null | undefined) => rows?.map((one) => one.id) ?? null;
  /** The events that are offered, or null for "cannot tell"; and how often the events are read for it when the first ones are enough. */
  const lists: Array<[string, () => Promise<unknown[] | null>, number]> = [
    ["what the app loads ahead", async () => {
      const { tier2 } = await buildFrontLoadPayload(database(), viewer, null, await getCompassProfile(database(), viewer));
      return idsOf(tier2.find((one) => one.type === "top_events")!.data as Row[] | null);
    }, 3], // two are for the first page
    ["Compass Home", async () => {
      const { startingSoon, tonightVibe, sources } = await buildCompassHomeProjection(database(), viewer, { localHour: 20 });
      assert.deepEqual([tonightVibe?.events[0], sources.tonightVibe], [startingSoon?.[0], sources.startingSoon]);
      return sources.startingSoon === "ok" ? idsOf(startingSoon) ?? [] : null;
    }, 4], // the next hours and tonight, and two for the next move
    ["search_events", async () => {
      const { candidates, info } = await executeCompassTool(database(), viewer, await getCompassProfile(database(), viewer), "search_events", {}) as Row;
      return candidates.length > 0 || /^No matching/.test(info) ? idsOf(candidates) : null;
    }, 1],
  ];
  for (const [name, ask, asksOnce] of lists) {
    it(`${name}: reads on to the event that is open`, async () => {
      before(120);
      assert.deepEqual(await ask(), [ids.event]);
    });

    it(`${name}: says that there is nothing only when the list was read to its end`, async () => {
      before(120); tables.events!.pop();
      assert.deepEqual(await ask(), []);
      tables.events = tables.events!.flatMap((row) => Array.from({ length: 10 }, () => ({ ...row, id: randomUUID() })));
      clearL1Cache();
      assert.equal(await ask(), null, "it stopped before the end");
    });

    it(`${name}: asks once while the first events are enough`, async () => {
      tables.events = Array.from({ length: 120 }, () => ({ ...tables.events![0]!, id: randomUUID() }));
      assert.ok((await ask())!.length > 0);
      assert.equal(reads.filter((table) => table === "events").length, asksOnce);
    });

    it(`${name}: reads on past the ordinary events to the one that is there for safety during a Safe Return session`, async () => {
      const ordinary = Array.from({ length: 60 }, () => ({ ...tables.events![0]!, id: randomUUID() }));
      tables.events = [...ordinary, { ...tables.events![0]!, title: "Embassy visit", category: "medical" }];
      tables.safe_return_sessions = [{ id: randomUUID(), user_id: viewer, status: "active" }];
      assert.deepEqual(await ask(), [ids.event]);
      faults.add("safe_return_sessions"); clearL1Cache();
      if (name !== "search_events") assert.equal(await ask(), null, "a state that cannot be read is still said");
    });
  }

  it("search_events reads no further when the person's own choices cannot be read: nothing may be suggested then", async () => {
    tables.events = Array.from({ length: 600 }, () => ({ ...tables.events![0]!, id: randomUUID() }));
    const profile = await getCompassProfile(database(), viewer);
    faults.add("compass_user_preferences"); reads = [];
    const { candidates, info } = await executeCompassTool(database(), viewer, profile, "search_events", {}) as Row;
    assert.deepEqual(candidates, []);
    assert.match(info, /^There are matches, but the traveler's own Compass settings could not be read/);
    assert.equal(reads.filter((table) => table === "events").length, 1);

    for (const person of tables.profiles!) if (person.id === author) person.account_status = "deactivated"; // no match has been seen then
    const unseen = await executeCompassTool(database(), viewer, profile, "search_events", {}) as Row;
    assert.deepEqual(unseen.candidates, []);
    assert.match(unseen.info, /^The traveler's own Compass settings could not be read just now.*NOT "no events"/);
  });
});

/** The ranking leaves the same things out as the search does. The search must count and name them, whoever left them out. */
describe("the searches of the assistant during a Safe Return session", () => {
  const session = () => { tables.safe_return_sessions = [{ id: randomUUID(), user_id: viewer, status: "active" }]; };
  beforeEach(() => { tables.circles = [{ id: randomUUID(), name: "Crew", owner_id: viewer }]; });
  const searches: Array<[string, string, Row, string]> = [
    ["search_events", "events", {}, ids.event],
    ["search_places", "discovery_places", {}, ids.place],
    ["get_group_recommendation", "events", { circleName: "Crew", kind: "events" }, ids.event],
    ["get_group_recommendation", "discovery_places", { circleName: "Crew", kind: "places" }, ids.place],
  ];
  for (const [tool, table, args, id] of searches) {
    const search = async (profile: any) => await executeCompassTool(database(), viewer, profile, tool, args) as Row;
    const own = () => getCompassProfile(database(), viewer);
    const offered = (answer: Row) => answer.candidates.map((one: Row) => one.id);

    for (const when of ["before", "after"] as const) {
      it(`${tool} (${table}) says that it withheld something, not that there is nothing; the profile was read ${when} the start`, async () => {
        if (when === "after") session();
        const profile = await own();
        session();
        const answer = await search(profile);
        assert.deepEqual(offered(answer), []);
        assert.match(answer.info, /^No candidates offered: 1 commercial or entertainment candidate withheld.*Safe Return/);
        assert.deepEqual([answer.safetyAttention.suppressed, answer.safetyAttention.withheld], [true, 1]);
      });
    }

    it(`${tool} (${table}) keeps what is there for safety, and counts the rest`, async () => {
      tables[table]!.push({ ...tables[table]![0]!, id: randomUUID() }, { ...tables[table]![0]!, id: randomUUID() });
      tables[table]![0]!.category = "medical";
      session();
      const answer = await search(await own());
      assert.deepEqual([offered(answer), answer.safetyAttention.withheld], [[id], 2]);
    });

    it(`${tool} (${table}) offers everything again after the session ended by way of another server`, async () => {
      session();
      const kept = await own();
      tables.safe_return_sessions = [];
      const answer = await search(kept);
      assert.deepEqual([offered(answer), answer.safetyAttention.withheld], [[id], 0]);
    });

    it(`${tool} (${table}) says that there is nothing when that is so`, async () => {
      tables[table] = []; session();
      const answer = await search(await own());
      assert.deepEqual([offered(answer), answer.safetyAttention.withheld], [[], 0]);
      assert.match(answer.info, /^No (matching|candidates satisfy)/);
    });
  }

  it("search_events counts every event that it withheld", async () => {
    tables.events = Array.from({ length: 60 }, () => ({ ...tables.events![0]!, id: randomUUID() }));
    session();
    const answer = await executeCompassTool(database(), viewer, await getCompassProfile(database(), viewer), "search_events", {}) as Row;
    assert.deepEqual([answer.candidates, answer.safetyAttention.withheld], [[], 60]);
    assert.doesNotMatch(answer.info, /could not look through/);
  });

  it("search_events says that it did not look through all events when it stopped before the end", async () => {
    tables.events = Array.from({ length: 600 }, () => ({ ...tables.events![0]!, id: randomUUID() }));
    session();
    const answer = await executeCompassTool(database(), viewer, await getCompassProfile(database(), viewer), "search_events", {}) as Row;
    assert.deepEqual(answer.candidates, []);
    assert.match(answer.info, /^No candidates offered: \d+ commercial.*could not look through all upcoming events/);
  });

  it("a search that goes on with what the profile knew says that the state could not be read", async () => {
    session();
    const profile = await getCompassProfile(database(), viewer);
    faults.add("safe_return_sessions");
    const { safetyAttention } = await executeCompassTool(database(), viewer, profile, "search_events", {}) as Row;
    assert.deepEqual([safetyAttention.consulted, safetyAttention.suppressed, safetyAttention.withheld], [false, true, 1]);
    assert.match(safetyAttention.info, /could not be read/);
  });

  it("a kept profile, as Discovery and Pulse take it, knows a session that started or ended by way of another server", async () => {
    const active = async () => (await getCompassProfile(database(), viewer)).safeReturnActive;
    assert.equal(await active(), false);
    session();
    assert.equal(await active(), true);
    faults.add("safe_return_sessions");
    assert.equal(await active(), false, "what it said when it was read");
    faults.delete("safe_return_sessions"); tables.safe_return_sessions = [];
    assert.equal(await active(), false);
  });
});

/** Both take the profile that is kept for two minutes, and a session that starts by way of another server does not renew it. */
describe("the cards for a chat and the suggestions in the assistant's prompt during a Safe Return session", () => {
  const thread = randomUUID();
  let prompt = "";
  const session = () => { tables.safe_return_sessions = [{ id: randomUUID(), user_id: viewer, status: "active" }]; };
  beforeEach(() => {
    _resetRateLimit();
    tables.feature_flags!.push({ flag: "COMPASS_TELEGRAPH", enabled: true });
    tables.message_threads = [{ id: thread, thread_type: "direct", trip_id: null }];
    tables.message_thread_members = [viewer, author].map((user_id) => ({ thread_id: thread, user_id, left_at: null }));
    tables.compass_conversations = [{ id: thread, user_id: viewer, last_active_at: new Date().toISOString() }];
    for (const other of ["posts", "discovery_places", "hidden_gems", "rent_buddy_profiles"]) tables[other] = [];
    _setTestOpenAI({ chat: { completions: { create: async ({ messages }: Row) => {
      prompt += JSON.stringify(messages);
      return { choices: [{ message: { role: "assistant", content: JSON.stringify({ message: "Hello", payload: null, quickActions: [] }) } }] };
    } } } } as any);
  });
  afterEach(() => { _setTestOpenAI(null); _resetRateLimit(); });

  const surfaces: Array<[string, () => Promise<boolean>]> = [
    ["GET /compass/telegraph", async () => {
      _resetRateLimit();
      const { status, body } = await get(compassRouter, "/compass/telegraph", {}, { threadId: thread });
      assert.equal(status, 200);
      return body.cards.some((one: Row) => one.id === ids.event);
    }],
    ["POST /compass/ask", async () => {
      prompt = "";
      const { status } = await get(compassRouter, "/compass/ask", {}, {}, { prompt: "Hello there", conversationId: thread });
      assert.equal(status, 200);
      assert.notEqual(prompt, "", "the model was asked");
      return /Ranked app suggestions[^"]*(Morning walk|Embassy visit)/.test(prompt);
    }],
  ];
  for (const [name, offersIt] of surfaces) {
    it(`${name}: sees at once that a session started by way of another server`, async () => {
      assert.equal(await offersIt(), true);
      session();
      assert.equal(await offersIt(), false);
      tables.events![0]!.title = "Embassy visit";
      assert.equal(await offersIt(), true, "what is there for safety stays");
    });

    it(`${name}: and that one ended`, async () => {
      session();
      assert.equal(await offersIt(), false);
      tables.safe_return_sessions = [];
      assert.equal(await offersIt(), true);
    });

    it(`${name}: offers only what holds either way while the sessions cannot be read`, async () => {
      assert.equal(await offersIt(), true);
      faults.add("safe_return_sessions");
      assert.equal(await offersIt(), false);
      tables.events![0]!.title = "Embassy visit";
      assert.equal(await offersIt(), true);
    });
  }
});

/** GET /compass/recommendations: such a page shows only some kinds, and the trip page adds tips of its own. */
describe("the shorter Compass lists of the trip page and the Passport", () => {
  const suggestions = async (surface: string) => {
    const { status, body } = await get(compassRouter, "/compass/recommendations", {}, { surface });
    return { status, body, kinds: (body.recommendations ?? []).map((one: Row) => one.type) as string[] };
  };
  const none = (...gone: string[]) => { for (const table of gone) tables[table] = []; };

  it("are whole when everything was read, and name nothing", async () => {
    for (const [surface, kinds] of [
      ["passport", ["event", "place"]], ["trip", ["event", "hidden_gem", "place"]], ["for_you", ["buddy", "event", "hidden_gem", "place", "post"]],
    ] as const) {
      const { status, body, kinds: served } = await suggestions(surface);
      assert.equal(status, 200);
      assert.deepEqual(served.filter((kind) => !kind.endsWith("_tip")).sort(), kinds, surface);
      assert.equal(body.unreadSources, undefined, surface);
    }
  });

  it("the Passport does not say that there is nothing because a post was read, which it does not show", async () => {
    faults.add("events"); faults.add("discovery_places");
    const { status, body } = await suggestions("passport");
    assert.equal(status, 503);
    assert.equal(body.recommendations, undefined);
  });

  it("nor when only the events could not be read and there is no place", async () => {
    faults.add("events"); none("discovery_places");
    assert.equal((await suggestions("passport")).status, 503);
  });

  it("the trip page does not offer its own tips in place of what could not be read", async () => {
    for (const table of ["events", "discovery_places", "hidden_gems"]) faults.add(table);
    const { status, body } = await suggestions("trip");
    assert.equal(status, 503);
    assert.equal(body.recommendations, undefined);
  });

  it("say what is missing when only a part could not be read", async () => {
    faults.add("events");
    for (const surface of ["passport", "trip", "for_you"]) {
      const { status, body, kinds } = await suggestions(surface);
      assert.equal(status, 200);
      assert.ok(kinds.includes("place"), surface);
      assert.deepEqual(body.unreadSources, ["events"], surface);
    }
  });

  it("an unread kind that the page never shows is neither an error nor missing", async () => {
    faults.add("posts"); faults.add("rent_buddy_profiles");
    for (const surface of ["passport", "trip"]) {
      const { status, body } = await suggestions(surface);
      assert.equal(status, 200);
      assert.equal(body.unreadSources, undefined, surface);
    }
    assert.deepEqual((await suggestions("for_you")).body.unreadSources, ["buddies", "posts"]);
    none("events", "discovery_places", "hidden_gems");
    const passport = await suggestions("passport"), trip = await suggestions("trip");
    assert.deepEqual([passport.status, passport.body.recommendations], [200, []]);
    assert.equal(trip.status, 200);
    assert.ok(trip.kinds.length > 0 && trip.kinds.every((kind) => kind.endsWith("_tip")), "only the tips of the page itself");
    faults.add("hidden_gems");
    assert.equal((await suggestions("passport")).status, 200, "gems are not on the Passport either");
    assert.equal((await suggestions("trip")).status, 503);
  });
});

describe("a Compass list of somebody who switched the suggestions of Buddies off", () => {
  const switched = (on: boolean) => {
    tables.compass_settings = [{ user_id: viewer, use_location: true, use_chosen_city: true, use_trip_data: true, use_saved_items: true, use_history: true,
      show_buddy_recommendations: on, show_people_recommendations: true, allow_smart_notifications: true, updated_at: "2026-12-01T00:00:00.000Z" }];
  };
  const nothingElse = () => { for (const table of ["posts", "events", "discovery_places", "hidden_gems"]) tables[table] = []; };
  const lists: Array<[string, () => Promise<{ status: number; body: Row }>, (body: Row) => string[]]> = [
    ["the feed", () => get(compassRouter, "/compass/feed", {}, {}), cardsOf],
    ["a section", compassList, cardsOf],
    ["the recommendations", () => get(compassRouter, "/compass/recommendations", {}, { surface: "for_you" }), (body) => body.recommendations.map((one: Row) => one.type)],
  ];
  for (const [name, ask, of] of lists) {
    it(`${name}: Buddies that cannot be read are neither an error nor missing`, async () => {
      switched(false);
      faults.add("rent_buddy_profiles");
      const some = await ask();
      assert.deepEqual([some.status, of(some.body).length > 0, some.body.unreadSources], [200, true, undefined]);
      nothingElse(); clearL1Cache();
      const none = await ask();
      assert.deepEqual([none.status, none.body.unreadSources], [200, undefined], "there is nothing, and that is known");
      assert.deepEqual(of(none.body), []);
    });

    it(`${name}: nor is the account of a Buddy who is not asked for`, async () => {
      switched(false); nothingElse();
      faultyBatches.add("profiles");
      assert.equal((await ask()).status, 200);
    });

    it(`${name}: they are still named when they are switched on, and nothing is said when the switch cannot be read`, async () => {
      switched(true);
      faults.add("rent_buddy_profiles");
      assert.deepEqual((await ask()).body.unreadSources, ["buddies"]);
      nothingElse(); clearL1Cache();
      assert.equal((await ask()).status, 503);
      switched(false); faults.add("compass_settings");
      assert.equal((await ask()).status, 503, "the switch");
    });
  }

  it("the page that is loaded ahead is not held back for them either", async () => {
    faults.add("rent_buddy_profiles");
    const ahead = async (show_buddy_recommendations: boolean) => {
      clearL1Cache();
      const settings = { use_location: true, use_chosen_city: true, use_trip_data: true, use_saved_items: true, show_buddy_recommendations, show_people_recommendations: true };
      const { tier1 } = await buildFrontLoadPayload(database(), viewer, null, await getCompassProfile(database(), viewer), { privacy: { revision: "now", suppressed: new Set(), settings } });
      return tier1.find((one) => one.type === "first_feed_page")!.data as Row | null;
    };
    assert.ok(cardsOf((await ahead(false))!).length > 0);
    assert.equal(await ahead(true), null);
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

describe("the posts of the strip Live from events", () => {
  const ask = (asked: string) => get(discoveryRouter, "/discovery/feed", {}, { ids: asked });
  const list = () => get(discoveryRouter, "/discovery/feed", {}, { city: "Lisbon", lat: "38.72", lng: "-9.14", radiusKm: "25", includePlaces: "0" });
  const shown = async () => (await list()).body.posts.map((post: Row) => post.id);
  const venuePost = randomUUID();
  /** A post belongs to the strip by the event it is linked to, or by the venue it names. */
  const linked = () => tables.posts![0]!, atVenue = () => tables.posts![1]!;
  const event = () => tables.events![0]!;
  beforeEach(() => {
    _clearEventPostsCache();
    const common = { author_id: author, status: "active", visibility: "public", post_status: "published", deleted_at: null, publish_eligible_at: null, published_at: null, content: "An evening #quiet",
      media_urls: [], location_city: "Lisbon", location_name: null, location_privacy_mode: "none", public_lat: null, public_lng: null, created_at: new Date().toISOString(), like_count: 0, comment_count: 0 };
    tables.posts = [{ ...common, id: ids.post, location_place_id: null }, { ...common, id: venuePost, location_place_id: "node/1" }];
    tables.discovery_places!.push({ osm_id: "node/1", name: "Hall", primary_category: "events", city: "Lisbon", lat: 38.72, lng: -9.14 });
    // The embedded rows are the rows themselves, as in the database.
    tables.post_event_links = [{ post_id: ids.post, event_id: ids.event, posts: linked(), events: event() }];
  });
  afterEach(() => _clearEventPostsCache());

  it("names the posts that may stay, needs no place or position for it, and leaves nothing behind", async () => {
    const { status, body } = await ask([ids.post, venuePost, randomUUID()].join(","));
    assert.equal(status, 200);
    assert.deepEqual(body, { still: [ids.post, venuePost], under: { [ids.post]: [ids.event], [venuePost]: [null] } });
    assert.deepEqual(writes, []);
  });

  const withdrawals: Array<[string, () => void, string[]]> = [
    ["a removed post", () => { linked().status = "removed"; }, [venuePost]],
    ["a deleted post", () => { linked().deleted_at = new Date().toISOString(); }, [venuePost]],
    ["a post that is not public any more", () => { linked().visibility = "trip_only"; }, [venuePost]],
    ["a venue's post whose author hides its place", () => { atVenue().location_privacy_mode = "hidden"; }, [ids.post]],
    ["a post whose event was cancelled", () => { event().state = "cancelled"; }, [venuePost]],
    ["a post that its author took off the event", () => { tables.post_event_links = []; }, [venuePost]],
    ["a post that its author took off the venue", () => { atVenue().location_place_id = null; }, [ids.post]],
    ["the posts of somebody the viewer blocked", () => { tables.blocks = [{ blocker_id: viewer, blocked_id: author }]; }, []],
    ["the posts of a closed account", () => { tables.profiles![1]!.account_status = "deleted"; }, []],
    ["the posts of an account that turned private", () => { tables.profiles![1]!.is_private = true; }, []],
    ["the posts on a subject the viewer hid", () => { tables.compass_user_preferences = [{ user_id: viewer, muted_topics: ["quiet"] }]; }, []],
  ];
  for (const [name, withdraw, rest] of withdrawals) {
    it(`leaves out ${name}, and so does the list, also the one it kept`, async () => {
      assert.deepEqual((await shown()).sort(), [ids.post, venuePost].sort());
      withdraw();
      const { status, body } = await ask(`${ids.post},${venuePost}`);
      assert.equal(status, 200);
      assert.deepEqual(body.still, rest);
      assert.deepEqual(await shown(), rest, "a card that left must not come back with the next read of the list");
    });
  }

  /** The other event sorts before the first one, or after it. */
  const twoEvents = (id: string, over: Row, reversed: boolean) => {
    _clearEventPostsCache();
    const first = { ...tables.events!.find((one) => one.id === ids.event)! };
    tables.events = [first, { ...first, id, ...over }];
    tables.post_event_links = tables.events.map((one) => ({ post_id: ids.post, event_id: one.id, posts: linked(), events: one }));
    if (reversed) tables.post_event_links.reverse();
  };
  const under = async () => (await list()).body.posts.filter((post: Row) => post.id === ids.post).map((post: Row) => post.linkedEventId);
  const FIRST = "00000000-0000-4000-8000-000000000000", LAST = "ffffffff-ffff-4fff-8fff-ffffffffffff";

  for (const [what, over] of [["closed", { state: "cancelled" }], ["far away", { location_lat: 52, location_lng: 4 }]] as const) {
    it(`a post with two events is listed under the one that is open and near when the other one is ${what}`, async () => {
      for (const id of [FIRST, LAST]) for (const reversed of [false, true]) {
        twoEvents(id, over, reversed);
        assert.deepEqual(await under(), [ids.event], id);
        assert.deepEqual(await under(), [ids.event], "from the kept list");
        const { still, under: events } = (await ask(ids.post)).body;
        assert.deepEqual([still, events[ids.post].includes(ids.event), events[ids.post].includes(id)], [[ids.post], true, what === "far away"], "the distance withdraws nothing");
      }
    });
  }

  it("a post with two events that are both open and near is listed once, under the same one in every read", async () => {
    for (const reversed of [false, true]) {
      twoEvents(FIRST, {}, reversed);
      assert.deepEqual(await under(), [FIRST]);
    }
  });

  it("a post whose shown event closes goes under its other event, and the question says so", async () => {
    twoEvents(FIRST, {}, false);
    assert.deepEqual(await under(), [FIRST]);
    tables.events!.find((one) => one.id === FIRST)!.state = "cancelled";
    assert.deepEqual((await ask(ids.post)).body, { still: [ids.post], under: { [ids.post]: [ids.event] } });
    assert.deepEqual(await under(), [ids.event], "from the kept list");
  });

  it("a post at a venue stays for its venue when its event closes or its author takes it off the event", async () => {
    for (const withdraw of [() => { event().state = "cancelled"; }, () => { tables.post_event_links = []; }]) {
      _clearEventPostsCache(); event().state = "open";
      tables.post_event_links = [{ post_id: venuePost, event_id: ids.event, posts: atVenue(), events: event() }];
      const shownUnder = async () => (await list()).body.posts.map((post: Row) => [post.id, post.linkedEventId, post.linkedEventTitle]);
      assert.deepEqual(await shownUnder(), [[venuePost, ids.event, "Morning walk"]]);
      withdraw();
      assert.deepEqual((await ask(venuePost)).body, { still: [venuePost], under: { [venuePost]: [null] } });
      assert.deepEqual(await shownUnder(), [[venuePost, null, null]]);
    }
  });

  authorRules([ids.post], () => ask(ids.post));

  it("cannot tell when it is not known who asks", async () => {
    const unknown = database();
    unknown.auth.getUser = (async () => ({ data: { user: null }, error: { message: "sign-in service unavailable", status: 503 } })) as any;
    _setTestClient(unknown, true);
    const { status, body } = await ask(ids.post);
    assert.equal(status, 503);
    assert.equal(body.still, undefined);
  });

  for (const table of ["post_event_links", "posts", "events", "discovery_places", "profiles", "blocks", "compass_user_preferences"]) {
    it(`says that it cannot tell when ${table} is not readable`, async () => {
      if (table === "profiles") faultyBatches.add(table); else faults.add(table);
      const { status, body } = await ask(`${ids.post},${venuePost}`);
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
    });
  }

  for (const table of ["posts", "post_event_links"]) {
    it(`the kept list serves nothing, and says so, while ${table} cannot be asked again`, async () => {
      await shown();
      faults.add(table);
      const { body } = await list();
      assert.deepEqual(body.posts, []);
      assert.deepEqual(body.refusal?.failedSources, ["event_posts"]);
    });
  }

  it("refuses what is not a short list of ids", async () => {
    for (const asked of ["", "osm-1", Array.from({ length: 41 }, () => randomUUID()).join(",")]) assert.equal((await ask(asked)).status, 400, asked.slice(0, 40));
  });
});

describe("trails, shared moments and emerging places in view", () => {
  const KINDS = ["trails", "shared_moments", "emerging_discoveries"] as const;
  type Kind = typeof KINDS[number];
  const ask = (kind: Kind, asked: string, query: Row = {}) =>
    get(outputKindsRouter, "/v1/discovery/recommendations/:kind", { kind }, { ids: asked, ...(kind === "emerging_discoveries" ? { destination: "Lisbon" } : {}), ...query });
  const list = async (kind: Kind) => {
    const { body } = await get(outputKindsRouter, "/v1/discovery/recommendations/:kind", { kind }, { destination: "Lisbon" });
    return body.items?.map((item: Row) => (item.id ?? item.place.id).replace(/^db\//, "")) as string[] | undefined;
  };
  const card = { trails: randomUUID(), shared_moments: randomUUID(), emerging_discoveries: ids.place };
  const flag = (name: string) => tables.feature_flags!.find((row) => row.flag === name)!;
  beforeEach(() => {
    for (const name of ["discovery_output_kinds_enabled", "shared_moments_enabled", "external_places_enabled", "live_places_enabled", "place_days_enabled"]) tables.feature_flags!.push({ flag: name, enabled: true });
    tables.trails = [{ id: card.trails, slug: "viewpoints", title: "Viewpoints", destination: "lisbon", destination_key: "lisbon", review_state: "approved", lifecycle_status: "active", created_at: new Date().toISOString() }];
    tables.shared_moment_memberships = [{ moment_id: card.shared_moments, user_id: viewer, status: "accepted", role: "member",
      shared_moments: { id: card.shared_moments, owner_id: author, status: "active", title: "Sunset", place_id: null, created_at: new Date().toISOString() } }];
    tables.place_momentum = [{ place_id: `db/${ids.place}`, trend_state: "emerging", recent_rate: 5, computed_at: new Date(Date.now() - 1_000).toISOString(),
      recent_unique_travelers: 40, window_unique_travelers: 40, source_surface: "discovery" }];
  });

  for (const kind of KINDS) {
    it(`${kind}: names what may stay, ranks nothing and leaves nothing behind`, async () => {
      const { status, body } = await ask(kind, `${card[kind]},${randomUUID()}`);
      assert.deepEqual([status, body], [200, { kind, still: [card[kind]] }]);
      assert.deepEqual(writes, []);
      assert.ok(!reads.includes("ranking_config") && !reads.includes("rank_events"));
    });
  }

  const withdrawals: Array<[Kind, string, () => void]> = [
    ["trails", "an archived trail", () => { tables.trails![0]!.lifecycle_status = "archived"; }],
    ["trails", "a trail whose approval was taken back", () => { tables.trails![0]!.review_state = "rejected"; }],
    ["shared_moments", "a moment its owner removed", () => { tables.shared_moment_memberships![0]!.shared_moments.status = "removed"; }],
    ["shared_moments", "a moment the viewer is no member of any more", () => { tables.shared_moment_memberships![0]!.status = "left"; }],
    ["shared_moments", "a moment of somebody the viewer blocked", () => { tables.blocks = [{ blocker_id: author, blocked_id: viewer }]; }],
    ["shared_moments", "a moment of somebody the viewer muted", () => { tables.user_mutes = [{ muter_id: viewer, muted_id: author }]; }],
    ["shared_moments", "a moment of a closed account", () => { tables.profiles![1]!.account_status = "deleted"; }],
    ["shared_moments", "every moment once Shared Moments are switched off", () => { flag("shared_moments_enabled").enabled = false; }],
    ["emerging_discoveries", "a removed place", () => { tables.discovery_places![0]!.status = "hidden"; }],
    ["emerging_discoveries", "a place a moderator withheld", () => { canonicalPlace("withheld"); }],
    ["emerging_discoveries", "a place of somebody the viewer blocked", () => { tables.blocks = [{ blocker_id: viewer, blocked_id: author }]; }],
    ["emerging_discoveries", "a place of a closed account", () => { tables.profiles![1]!.account_status = "deleted"; }],
    ["emerging_discoveries", "a place too few people went to for its trend to be told", () => { tables.place_momentum![0]!.recent_unique_travelers = 1; }],
    ["emerging_discoveries", "a place whose trend a reviewer suppressed", () => {
      tables.trend_integrity_reviews = [{ subject_kind: "place", subject_id: `db/${ids.place}`, verdict: "suppressed", created_at: new Date().toISOString() }]; }],
  ];
  for (const [kind, name, withdraw] of withdrawals) {
    it(`leaves out ${name}, and so does the list`, async () => {
      assert.deepEqual(await list(kind), [card[kind]]);
      withdraw();
      const { status, body } = await ask(kind, card[kind]);
      assert.equal(status, 200);
      assert.deepEqual(body.still, []);
      assert.deepEqual((await list(kind)) ?? [], []);
    });
  }

  describe("emerging places when the run of the trends is outdated, or was made by a server whose clock is ahead", () => {
    const kind = "emerging_discoveries";
    const runAt = (ms: number) => { tables.place_momentum![0]!.computed_at = new Date(Date.now() + ms).toISOString(); };
    const TIMES = [-11 * 60_000, 30_000];

    it("stay on the screen, though the list offers them to nobody new", async () => {
      for (const ms of TIMES) {
        runAt(ms);
        assert.deepEqual((await ask(kind, card[kind])).body.still, [card[kind]]);
        assert.deepEqual((await list(kind)) ?? [], []);
      }
    });

    for (const [name, withdraw] of [
      ...withdrawals.filter(([of]) => of === kind).map(([, name, withdraw]) => [name, withdraw] as const),
      ["any place while a protected zone is active", () => { tables.protected_zones = [{ id: randomUUID(), active: true }]; }] as const,
    ]) {
      it(`but not ${name}`, async () => {
        runAt(TIMES[0]!);
        withdraw();
        const { status, body } = await ask(kind, card[kind]);
        assert.deepEqual([status, body.still], [200, []]);
      });
    }
  });

  it("cannot tell about emerging places when there is no run of the trends at all, but an active protected zone still takes them away", async () => {
    const kind = "emerging_discoveries";
    tables.place_momentum = [];
    const { status, body } = await ask(kind, card[kind]);
    assert.deepEqual([status, body.still], [503, undefined]);
    assert.deepEqual((await list(kind)) ?? [], []);
    tables.protected_zones = [{ id: randomUUID(), active: true }];
    const zoned = await ask(kind, card[kind]);
    assert.deepEqual([zoned.status, zoned.body.still], [200, []]);
  });

  it("names nothing once an operator switched these recommendations off", async () => {
    flag("discovery_output_kinds_enabled").enabled = false;
    for (const kind of KINDS) assert.deepEqual((await ask(kind, card[kind])).body.still, [], kind);
  });

  it("cannot tell while Discovery is stopped: a stop is about the ranking and withdraws no item", async () => {
    tables.feature_flags!.push({ flag: "disable_discovery_pde", enabled: true });
    for (const kind of KINDS) {
      const { status, body } = await ask(kind, card[kind]);
      assert.deepEqual([status, body.still], [503, undefined], kind);
    }
  });

  const unread: Array<[Kind, string]> = [
    ["trails", "feature_flags"], ["trails", "trails"],
    ["shared_moments", "feature_flags"], ["shared_moments", "shared_moment_memberships"], ["shared_moments", "blocks"], ["shared_moments", "user_mutes"], ["shared_moments", "profiles"],
    ["emerging_discoveries", "feature_flags"], ["emerging_discoveries", "place_momentum"], ["emerging_discoveries", "protected_zones"], ["emerging_discoveries", "trend_integrity_reviews"],
    ["emerging_discoveries", "discovery_places"], ["emerging_discoveries", "places"], ["emerging_discoveries", "blocks"], ["emerging_discoveries", "user_mutes"], ["emerging_discoveries", "profiles"],
  ];
  for (const [kind, table] of unread) {
    it(`${kind}: says that it cannot tell when ${table} is not readable`, async () => {
      if (table === "profiles") faultyBatches.add(table); else faults.add(table);
      const { status, body } = await ask(kind, card[kind]);
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
    });
  }

  it("cannot tell when only the switch of Shared Moments is not readable", async () => {
    for (const name of ["shared_moments_enabled", "live_places_enabled"]) {
      faults = new Set([`feature_flags:${name}`]);
      const { status, body } = await ask("shared_moments", card.shared_moments);
      assert.deepEqual([status, body.still], [503, undefined], name);
    }
  });

  it("refuses what is not a short list of ids, and emerging places without a city", async () => {
    for (const asked of ["", "osm-1", Array.from({ length: 41 }, () => randomUUID()).join(",")]) assert.equal((await ask("trails", asked)).status, 400, asked.slice(0, 40));
    assert.equal((await ask("emerging_discoveries", ids.place, { destination: "" })).status, 400);
  });
});

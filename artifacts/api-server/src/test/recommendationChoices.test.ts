/**
 * The Compass Preferences page and what somebody is then recommended.
 *
 * Every test saves through the store (or the feedback route's function) and
 * looks at the list a surface serves, switches back, and looks again.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import { processFeedback } from "../compass/CompassFeedbackEngine.js";
import { compassPreferencesPatchSchema } from "../lib/compassChoices.js";
import { buildSection } from "../compass/CompassFeedBuilder.js";
import { hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine.js";
import { buildFallbackFeed } from "../compass/CompassFallbackFeedBuilder.js";
import { buildFrontLoadPayload } from "../compass/CompassFrontLoadEngine.js";
import { clearCompassProfileCache, getCompassProfile } from "../compass/CompassProfileService.js";
import { buildPreferences } from "../compass/PassportRemembersService.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { applyColdStart } from "../lib/discoveryCandidates/viewerColdStart.js";
import { filterEligibleMediaCandidates } from "../lib/mediaEligibility.js";
import { clearL1Cache } from "../compass/CompassCacheEngine.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { _setTestClient } from "../lib/http.js";
import { _clearCompassHomeCache } from "../routes/compassHome.js";
import { keepRecommendations, liftLanguages, type Recommended } from "../lib/recommendationChoices.js";
import { makeChoicesDb } from "./helpers/choicesDb.js";

const ME = "00000000-0000-4000-8000-0000000000c1";
const VERA = "00000000-0000-4000-8000-0000000000a1", UNA = "00000000-0000-4000-8000-0000000000a2";
const LOW = "00000000-0000-4000-8000-0000000000a3", TEAM = "00000000-0000-4000-8000-0000000000a4";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

type Row = Record<string, any>;
const post = (n: number, author: string, content: string, more: Row = {}): Row => ({
  id: uuid(n), author_id: author, content, created_at: soon(-n / 60), location_city: "Rome", location_country: "IT", status: "active",
  visibility: "public", post_status: "published", trip_id: null, category: null, original_language: null, location_verified: false, like_count: 100 - n,
  post_media: [], pulse_geo_tags: null, profiles: { id: author, username: "u" }, ...more,
});
const event = (n: number, host: string, title: string, more: Row = {}): Row => ({
  id: uuid(n), host_id: host, title, description: null, category: null, starts_at: soon(3), ends_at: soon(5), city: "Rome", country: "IT",
  max_attendees: null, going_count: 0, visibility: "public", state: "open", tags: [], created_at: soon(-1), ...more,
});

const POSTS = { food: uuid(1), party: uuid(2), una: uuid(3), low: uuid(4), team: uuid(5), mine: uuid(6) };
const EVENTS = { museum: uuid(11), club: uuid(12), una: uuid(13), casino: uuid(14), wine: uuid(15) };
const PLACES = { bar: uuid(21), cafe: uuid(22), una: uuid(23) };
const GEMS = { cheap: uuid(31), mid: uuid(32), lux: uuid(33), plain: uuid(34) };

function world() {
  const gem = (id: string, price: string | null): Row => ({
    id, name: `gem ${id.slice(-2)}`, category: "viewpoint", city: "Rome", country: "IT", submitted_by: VERA, created_at: soon(-2), status: "active",
    sensitivity_level: "public", visibility: "public", moderation_status: null, vibe_tags: ["quiet"], price_range: price,
  });
  const place = (id: string, name: string, category: string, by: string | null): Row => ({
    id, name, category, primary_category: null, place_type: null, city: "Rome", status: "active", rating: 4, submitted_by: by, created_at: soon(-2), verified: true,
  });
  return makeChoicesDb({
    feature_flags: [{ flag: "COMPASS_ENABLED", enabled: true }, { flag: "COMPASS_FEED_ENABLED", enabled: true }],
    profiles: [
      { id: ME, account_status: "active", spoken_languages: ["nl"], travel_styles: ["solo"], interests: [] },
      { id: VERA, account_status: "active", verified: true }, { id: UNA, account_status: "active", verified: false },
      { id: LOW, account_status: "active", verified: true }, { id: TEAM, account_status: "active", is_official: true },
    ],
    trust_profiles: [{ user_id: LOW, overall_score: 20 }, { user_id: VERA, overall_score: 60 }],
    user_location_state: [{ user_id: ME, city: "Rome", country: "IT", source: "gps", permission_status: "granted" }],
    posts: [
      post(1, VERA, "Best pasta #RomaFood", { category: "food" }), post(2, VERA, "Dancing", { category: "nightlife" }),
      post(3, UNA, "Hello from Rome"), post(4, LOW, "Rough day"), post(5, TEAM, "News from Rumazi"),
      post(6, ME, "My own #RomaFood", { category: "nightlife" }),
    ],
    events: [
      event(11, VERA, "Museum tour", { category: "Culture" }), event(12, VERA, "Big night", { category: "Nightlife", tags: ["Techno"] }),
      event(13, UNA, "Picnic"), event(14, VERA, "Poker", { category: "casino" }), event(15, VERA, "Wine tasting in the park", { category: "Social" }),
    ],
    discovery_places: [place(PLACES.bar, "Da Mario", "bar", VERA), place(PLACES.cafe, "Caffè", "cafe", null), place(PLACES.una, "Garden", "park", UNA)],
    hidden_gems: [gem(GEMS.cheap, "$"), gem(GEMS.mid, "$$"), gem(GEMS.lux, "$$$"), gem(GEMS.plain, null)],
    compass_user_preferences: [],
  });
}

/** The filters that the surfaces use and the store's fake leaves out. A gate that is not about the choices answers "yes". */
function client(db: ReturnType<typeof makeChoicesDb>): any {
  const wide = (name: string) => {
    const b = db.from(name);
    const more: ((row: Row) => boolean)[] = [];
    const add = (test: (row: Row) => boolean) => { more.push(test); return b; };
    for (const [op, holds] of Object.entries({
      gt: (a: any, v: any) => a > v, gte: (a: any, v: any) => a >= v, lt: (a: any, v: any) => a < v, lte: (a: any, v: any) => a <= v,
      like: (a: any, v: string) => String(a ?? "").startsWith(v.replaceAll("%", "")),
      ilike: (a: any, v: string) => String(a ?? "").toLowerCase().includes(v.replaceAll("%", "").toLowerCase()),
    })) b[op] = (key: string, value: any) => add((row) => holds(row[key], value));
    let most = Infinity;
    b.limit = (n: number) => { most = n; return b; };
    b.or = () => b; b.not = () => b; b.contains = () => b; b.overlaps = () => b;
    b.throwOnError = () => b; b.abortSignal = () => b;
    const plain = b.then;
    b.then = (done: any, failed: any) => plain((read: any) => {
      if (Array.isArray(read.data)) read.data = read.data.filter((row: Row) => more.every((test) => test(row))).slice(0, most);
      return { ...read, count: read.data?.length ?? null };
    }).then(done, failed);
    return b;
  };
  return {
    from: wide, rpc: async () => ({ data: [], error: null }),
    auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) },
  };
}

let db: ReturnType<typeof world>, sc: any;
beforeEach(() => { db = world(); sc = client(db); _setTestClient(sc, true); forgetEverything(); });
afterEach(forgetEverything);
function forgetEverything() { clearCompassProfileCache(); clearL1Cache(); _clearCompassHomeCache(); invalidateFlagsCache(); }

const save = async (body: object) => {
  const { boost_visibility_enabled: _boost, ...patch } = compassPreferencesPatchSchema.parse(body);
  assert.equal((await saveCompassPreferences(sc, ME, patch)).error, null);
};

async function served(routers: any[], path: string, status = 200): Promise<any> {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(...routers);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, { headers: { authorization: "Bearer t" } });
    assert.equal(answer.status, status, path);
    return await answer.json();
  } finally { server.close(); }
}
const http = async (path: string, status = 200) => served(await Promise.all(["compassHome", "compass", "pulse", "posts"].map(async (name) => (await import(`../routes/${name}.js`)).default)), path, status);

const bare = (id: unknown) => String(id).replace(/^(?:place|gem):/, "");
const feedItems = async (more = {}): Promise<any[]> => {
  const profile = await getCompassProfile(sc, ME);
  const built = await buildSection("for_you", await hydrateCompassItems(sc, profile), profile, buildCompassContext(profile, defaultSignals(profile)), sc, null, more);
  return built.section.items.map((one) => one.item);
};
/** Every surface, as the ids it serves. */
const SURFACES: Record<string, () => Promise<Set<string>>> = {
  "the feed": async () => new Set((await feedItems()).map((item) => bare(item.id))),
  "GET /compass/feed": async () => new Set((await http("/compass/feed?tzOffsetMinutes=0")).sections.flatMap((s: any) => s.items.map((one: any) => bare(one.item.id)))),
  "GET /compass/home": async () => new Set(((await http("/compass/home?tzOffsetMinutes=0")).startingSoon ?? []).map((one: any) => one.id)),
  "the fallback feed": async () => new Set((await buildFallbackFeed(sc, ME, await getCompassProfile(sc, ME), "test")).safeItems.map((one) => one.id)),
  "the front-load": async () => {
    const page = await buildFrontLoadPayload(sc, ME, null, await getCompassProfile(sc, ME));
    return new Set([...page.tier1, ...page.tier2].filter((one) => ["city_pulse_preview", "top_events"].includes(one.type)).flatMap((one) => (one.data as any[]).map((row) => row.id)));
  },
  "Compass ask, events": async () => new Set((((await executeCompassTool(sc, ME, await getCompassProfile(sc, ME), "search_events", { limit: 10 })) as any).candidates ?? []).map((one: any) => one.id)),
  "Compass ask, places": async () => new Set((((await executeCompassTool(sc, ME, await getCompassProfile(sc, ME), "search_places", { limit: 10 })) as any).candidates ?? []).map((one: any) => one.id)),
  "GET /pulse": async () => new Set((await http("/pulse")).posts.map((one: any) => one.id)),
  "GET /posts": async () => new Set((await http("/posts")).posts.map((one: any) => one.id)),
};
/** What a surface could show of these before anything was chosen. */
const HOLDS: Record<string, string[]> = {
  "the feed": [...Object.values(POSTS), ...Object.values(EVENTS), ...Object.values(PLACES), ...Object.values(GEMS)],
  "GET /compass/feed": [...Object.values(POSTS), ...Object.values(EVENTS), ...Object.values(PLACES), ...Object.values(GEMS)],
  "GET /compass/home": Object.values(EVENTS),
  "the fallback feed": Object.values(POSTS),
  "the front-load": [POSTS.food, POSTS.party, POSTS.una, POSTS.low, POSTS.team, EVENTS.museum, EVENTS.club, EVENTS.una],
  "Compass ask, events": Object.values(EVENTS),
  "Compass ask, places": Object.values(PLACES),
  "GET /pulse": Object.values(POSTS),
  "GET /posts": Object.values(POSTS),
};

/** Saved on: `gone` leaves every surface that could show it and `stays` stays. Saved off: it is back. */
async function proves(on: object, off: object, gone: string[], stays: string[]) {
  const look = async (hidden: string[], when: string) => {
    for (const [name, serve] of Object.entries(SURFACES)) {
      const shown = await serve(), could = new Set(HOLDS[name]!);
      for (const id of hidden) assert.equal(shown.has(id), false, `${name} still shows ${id.slice(-2)} ${when}`);
      for (const id of [...stays, ...(hidden.length ? [] : gone)].filter((one) => could.has(one))) {
        // The front-load shows the first few only; what is left moves up.
        if (name !== "the front-load") assert.equal(shown.has(id), true, `${name} does not show ${id.slice(-2)} ${when}`);
      }
      assert.ok(shown.size > 0, `${name} is empty ${when}`);
    }
  };
  await look([], "before");
  await save(on);
  await look(gone, "after saving");
  await save(off);
  await look([], "after switching back");
}

describe("each choice, on every surface that recommends", () => {
  it("a hidden category is gone, with the kinds of venue that belong to it, and comes back whole", () => proves(
    { list_changes: { hidden_categories: { add: ["Night Life", "nightlife"] } } }, { list_changes: { hidden_categories: { remove: ["night_life", "nightlife"] } } },
    [POSTS.party, EVENTS.club, EVENTS.casino, PLACES.bar], [POSTS.mine, POSTS.food, EVENTS.museum, PLACES.cafe, GEMS.plain]));

  it("a muted topic is gone from texts and from tags", () => proves(
    { list_changes: { muted_hashtags: { add: ["#romafood", "techno"] } } }, { list_changes: { muted_hashtags: { remove: ["romafood", "techno"] } } },
    [POSTS.food, EVENTS.club], [POSTS.mine, POSTS.party, EVENTS.museum]));

  it("an excluded budget style is gone; without a known price an item stays", async () => {
    await proves({ exclude_budget_styles: ["luxury"] }, { exclude_budget_styles: [] }, [GEMS.lux], [GEMS.cheap, GEMS.mid, GEMS.plain, POSTS.food]);
    await proves({ exclude_budget_styles: ["budget"] }, { exclude_budget_styles: [] }, [GEMS.cheap], [GEMS.lux, GEMS.mid, GEMS.plain]);
  });

  it("no alcohol, no clubs", async () => {
    await proves({ avoid_styles: ["alcohol"] }, { avoid_styles: [] }, [PLACES.bar, EVENTS.wine, EVENTS.club], [PLACES.cafe, EVENTS.museum]);
    await proves({ avoid_styles: ["clubs"] }, { avoid_styles: [] }, [EVENTS.club], [PLACES.bar, EVENTS.wine]);
  });

  it("verified users only: nobody else and nothing of theirs; Rumazi, places of nobody and one's own stay", () => proves(
    { verified_users_only: true }, { verified_users_only: false },
    [POSTS.una, EVENTS.una, PLACES.una], [POSTS.food, POSTS.team, POSTS.mine, PLACES.cafe, PLACES.bar]));

  it("safety, cautious: no low trust, no adult venues; everything else stays", () => proves(
    { safety_preference: "cautious" }, { safety_preference: "standard" },
    [POSTS.low, EVENTS.casino], [POSTS.una, EVENTS.una, PLACES.bar, EVENTS.club, POSTS.mine]));

  it("safety, very safe: also only verified people, no bars and no clubs", () => proves(
    { safety_preference: "very_safe" }, { safety_preference: "standard" },
    [POSTS.low, POSTS.una, POSTS.party, EVENTS.una, EVENTS.casino, EVENTS.club, EVENTS.wine, PLACES.bar, PLACES.una], [POSTS.food, POSTS.team, POSTS.mine, EVENTS.museum, PLACES.cafe]));
});

describe("when the choices or the authors cannot be read", () => {
  it("the closed answer: nobody unverified, no bars", async () => {
    db.unreadable.add("compass_user_preferences");
    for (const name of ["the feed", "the fallback feed", "Compass ask, events", "Compass ask, places", "GET /pulse", "GET /posts"]) {
      const shown = await SURFACES[name]!();
      for (const id of [POSTS.una, POSTS.low, EVENTS.una, EVENTS.club, PLACES.bar, PLACES.una]) assert.equal(shown.has(id), false, `${name} shows ${id.slice(-2)}`);
    }
  });

  it("GET /compass/feed says that it could not check, and shows nothing", async () => {
    db.unreadable.add("compass_user_preferences");
    assert.deepEqual(Object.keys(await http("/compass/feed?tzOffsetMinutes=0", 503)).includes("sections"), false);
  });

  it("an author who cannot be checked is not shown", async () => {
    const row = { id: 1, by: VERA };
    const keep = (choices: object) => keepRecommendations(sc, ME, [row], (one) => ({ kind: "post", authorId: one.by }), { choices: choices as any });
    const { DEFAULT_CHOICES } = await import("../lib/compassChoices.js");
    assert.equal((await keep({ ...DEFAULT_CHOICES, verifiedUsersOnly: true })).length, 1);
    db.unreadable.add("profiles");
    assert.equal((await keep({ ...DEFAULT_CHOICES, verifiedUsersOnly: true })).length, 0);
    db.unreadable.clear(); db.unreadable.add("trust_profiles");
    assert.equal((await keep({ ...DEFAULT_CHOICES, safety: "cautious" })).length, 0);
  });
});

describe("a change saved on another server", () => {
  it("counts on the next request here, although the page is cached", async () => {
    for (const name of ["GET /compass/feed", "GET /compass/home"]) {
      assert.ok((await SURFACES[name]!()).has(EVENTS.club), name);
      db.tables.compass_user_preferences = [{ user_id: ME, hidden_categories: ["nightlife"] }];
      assert.equal((await SURFACES[name]!()).has(EVENTS.club), false, name);
      db.tables.compass_user_preferences = [];
      assert.ok((await SURFACES[name]!()).has(EVENTS.club), name);
    }
  });
});

describe("feedback on a card", () => {
  const send = (action: string, more: object = {}) =>
    processFeedback(sc, ME, { recommendationId: "x", itemType: "event", action, ...more } as any);
  const stored = () => db.tables.compass_user_preferences![0] ?? {};

  it("the card carries what to send, and hiding its category lowers no weight", async () => {
    const card = (await feedItems()).find((item) => bare(item.id) === EVENTS.club);
    assert.deepEqual(card.feedback, { category: "Nightlife", hashtags: ["techno"] });
    assert.deepEqual((await feedItems()).find((item) => item.id === POSTS.food).feedback, { category: "food", hashtags: ["romafood"] });
    assert.equal((await send("hide_category", { category: card.feedback.category })).updated, true);
    assert.deepEqual([stored().hidden_categories, stored().category_weights], [["nightlife"], undefined]);
    assert.equal((await SURFACES["the feed"]!()).has(EVENTS.club), false);
    await save({ list_changes: { hidden_categories: { remove: ["nightlife"] } } });
    assert.ok((await SURFACES["the feed"]!()).has(EVENTS.club));
  });

  it("without a category nothing is hidden: not every event", async () => {
    assert.equal((await send("hide_category")).updated, false);
    assert.ok((await SURFACES["the feed"]!()).has(EVENTS.museum));
  });

  it("a hashtag and a topic go into the one list the page shows", async () => {
    await send("mute_hashtag", { hashtag: "#RomaFood" });
    await send("mute_topic", { topic: "Techno" });
    assert.deepEqual([stored().muted_hashtags, stored().muted_topics], [["romafood", "techno"], undefined]);
    const shown = await SURFACES["the feed"]!();
    assert.deepEqual([shown.has(POSTS.food), shown.has(EVENTS.club)], [false, false]);
  });

  it("no alcohol keeps what another phone saved in between", async () => {
    await save({ exclude_budget_styles: ["luxury"] });
    let once = true;
    db.beforeUpdate = (table) => { if (once && table === "compass_user_preferences") { once = false; stored().exclude_budget_styles = ["luxury", "budget"]; } };
    await send("no_alcohol");
    assert.deepEqual(stored().exclude_budget_styles, ["luxury", "budget", "alcohol"]);
  });
});

describe("languages", () => {
  // Without the two places that are given to authors nobody saw lately.
  const order = async () => (await feedItems({ skipFairExposure: true })).filter((item) => item.type === "post").map((item) => item.id);
  const twins = () => {
    const at = soon(-1);
    Object.assign(db.tables, { events: [], discovery_places: [], hidden_gems: [] });
    db.tables.posts = [post(1, VERA, "Hallo", { created_at: at, original_language: "nl" }), post(2, VERA, "Hola", { created_at: at, original_language: "es" })];
  };

  it("a chosen language ranks higher in the feed and hides nothing; without a choice the order is that of before", async () => {
    twins();
    const before = (await feedItems({ skipFairExposure: true })).filter((item) => item.type === "post");
    assert.ok(before.every((item) => item.languageCode === undefined));
    for (const [code, first, second] of [["es", POSTS.party, POSTS.food], ["nl", POSTS.food, POSTS.party]]) {
      await save({ preferred_languages: [code] });
      assert.deepEqual(await order(), [first, second], String(code));
    }
    await save({ preferred_languages: [] });
    assert.deepEqual(await order(), before.map((item) => item.id));
  });

  it("in Pulse and in the list of all posts it moves up", async () => {
    db.tables.posts = [post(1, VERA, "Hallo", { original_language: "nl" }), post(2, VERA, "Hola", { original_language: "es" })];
    for (const path of ["/pulse", "/posts"]) {
      const ids = async () => (await http(path)).posts.map((one: any) => one.id);
      assert.deepEqual(await ids(), [POSTS.food, POSTS.party], path);
      await save({ preferred_languages: ["es"] });
      assert.deepEqual(await ids(), [POSTS.party, POSTS.food], path);
      await save({ preferred_languages: [] });
    }
    assert.deepEqual(liftLanguages(["a", "b", "c", "d", "e", "f", "g", "es"], (one) => one, { preferredLanguages: ["es"] }), ["a", "b", "es", "c", "d", "e", "f", "g"]);
  });

  it("is about reading: the languages somebody speaks stay known", async () => {
    await save({ preferred_languages: ["es"] });
    const profile = await getCompassProfile(sc, ME);
    assert.deepEqual([profile.preferredLanguages, profile.spokenLanguages], [["es"], ["nl"]]);
  });
});

describe("how somebody travels", () => {
  it("a style chosen here counts for the own ranking, and is not on the profile others see", async () => {
    await save({ list_changes: { travel_styles: { add: ["backpacker"] } } });
    assert.deepEqual((await getCompassProfile(sc, ME)).travelStyles, ["solo", "backpacker"]);
    assert.deepEqual((await buildPreferences(sc, ME)).filter((one) => one.label === "Travel style").map((one) => one.title), ["solo", "backpacker"]);
    const cold = await applyColdStart(sc, { userId: ME, city: null, followedIds: new Set(), interestTags: new Set() } as any);
    assert.ok(cold.viewer.interestTags.has("backpacker"));
    assert.deepEqual(db.tables.profiles![0]!.travel_styles, ["solo"]);
    await save({ list_changes: { travel_styles: { remove: ["backpacker"] } } });
    assert.deepEqual((await getCompassProfile(sc, ME)).travelStyles, ["solo"]);
  });
});

describe("public meetups only", () => {
  const meetups = [
    { id: "public", host: VERA, visibility: "public" }, { id: "friends", host: VERA, visibility: "friends_only" },
    { id: "invited", host: VERA, visibility: "invite_only" }, { id: "joined", host: VERA, visibility: "friends_only", theirs: true }, { id: "mine", host: ME, visibility: "invite_only" },
  ];
  const shown = async () => (await keepRecommendations(sc, ME, meetups, (one): Recommended => ({ kind: "event", authorId: one.host, visibility: one.visibility, theirs: one.theirs }))).map((one) => one.id);

  it("leaves out what is for friends or by invitation; what one joined or hosts stays", async () => {
    assert.equal((await shown()).length, 5);
    await save({ public_meetups_only: true });
    assert.deepEqual(await shown(), ["public", "joined", "mine"]);
    await save({ public_meetups_only: false });
    assert.equal((await shown()).length, 5);
    await save({ safety_preference: "very_safe" });
    assert.deepEqual(await shown(), ["public", "joined", "mine"]);
  });

  it("the Events list of friends' events", async () => {
    const { default: events } = await import("../routes/events.js");
    db.tables.events = [event(11, VERA, "Open"), event(12, VERA, "For friends", { visibility: "friends_only" }), event(13, VERA, "Joined", { visibility: "friends_only" })];
    db.tables.user_friendships = [{ user_a: ME, user_b: VERA }];
    db.tables.event_rsvps = [{ event_id: uuid(13), user_id: ME, status: "going" }];
    const list = async () => (await served([events], "/events")).events.map((one: any) => one.id).sort();
    assert.deepEqual(await list(), [uuid(11), uuid(12), uuid(13)]);
    await save({ public_meetups_only: true });
    assert.deepEqual(await list(), [uuid(11), uuid(13)]);
  });
});

describe("the words of a category", () => {
  const leaves = async (choice: object, item: Partial<Recommended>) => {
    const { DEFAULT_CHOICES } = await import("../lib/compassChoices.js");
    return (await keepRecommendations(sc, ME, [1], () => ({ kind: "place", ...item }), { choices: { ...DEFAULT_CHOICES, ...choice } as any })).length === 0;
  };
  it("one spelling, singular and plural, and the tab a venue is listed under", async () => {
    for (const [hidden, labels, gone] of [
      ["beach", ["beaches"], true], ["beaches", ["Beach & Water"], true], ["food", ["Food & Drinks"], true], ["food", ["cafe"], true],
      ["nightlife", ["cocktail_bar"], true], ["nightlife", ["Barbecue"], false], ["nightlife", ["book club"], false], ["events", ["museum"], false], ["food", ["museum"], false],
    ] as const) assert.equal(await leaves({ hiddenCategories: [hidden] }, { labels: [...labels] }), gone, `${hidden}: ${labels}`);
    assert.equal(await leaves({ hiddenCategories: ["places"] }, {}), true);
  });
  it("alcohol is not every bar and not every meal", async () => {
    for (const [labels, title, gone] of [[["juice bar"], "Fresh", false], [["Food & Drinks"], "Dinner", false], [["pub"], "x", true], [["Social"], "Silom rooftop bar crawl", true]] as const)
      assert.equal(await leaves({ avoid: ["alcohol"] }, { labels: [...labels], title }), gone, title);
  });
  it("a Buddy leaves when all that they offer was refused", async () => {
    assert.equal(await leaves({ hiddenCategories: ["nightlife"] }, { kind: "buddy", labels: [["nightlife", "food"]] }), false);
    assert.equal(await leaves({ hiddenCategories: ["nightlife"] }, { kind: "buddy", labels: [["nightlife"]] }), true);
  });
});

describe("the For You video feed", () => {
  it("leaves out what was refused; the feed of follows and of saves is not asked", async () => {
    const { choicesForRecommendations } = await import("../lib/recommendationChoices.js");
    const media = [{ id: uuid(41), processing_status: "ready", moderation_status: "approved" }];
    const rows = [post(1, VERA, "a", { category: "nightlife", post_media: media }), post(3, UNA, "b", { post_media: media })];
    const serve = async (choices?: any) => (await filterEligibleMediaCandidates(rows as any, {
      viewerUserId: ME, feedType: "for_you", followedCreatorIds: new Set(), choices }, sc)).eligible.map((row) => row.id);
    await save({ list_changes: { hidden_categories: { add: ["nightlife"] } } });
    assert.deepEqual(await serve(await choicesForRecommendations(sc, ME)), [POSTS.una]);
    assert.deepEqual(await serve(), [POSTS.food, POSTS.una]);
  });
});

describe("the lists that are not Compass", () => {
  const flag = (name: string) => db.tables.feature_flags!.push({ flag: name, enabled: true });
  /** Hidden: `gone` is no longer there and `stays` is; shown again: both. */
  const proveList = async (ids: () => Promise<string[]>, gone: string, stays: string, on: object, off: object) => {
    const both = async (when: string) => { const got = await ids(); assert.ok(got.includes(gone) && got.includes(stays), `${when}: ${got}`); };
    await both("before");
    await save(on);
    const left = await ids();
    assert.deepEqual([left.includes(gone), left.includes(stays)], [false, true], String(left));
    await save(off);
    await both("after switching back");
  };
  const NIGHT = { list_changes: { hidden_categories: { add: ["nightlife"] } } }, DAY = { list_changes: { hidden_categories: { remove: ["nightlife"] } } };
  const VERIFIED = { verified_users_only: true }, ANYBODY = { verified_users_only: false };

  it("Discovery, served from the cache that everybody shares; a place that is opened stays open", async () => {
    const { default: discovery, _injectTestCacheEntry, _clearTestCacheEntry, _setTestDbPlacesOverride } = await import("../routes/discovery.js");
    const key = "rome:for_you:10:at(41.9,12.5)";
    const venue = (id: string, type: string) => ({ id, name: id, category: "for_you", type, description: null, distanceKm: 1, lat: 41.9, lng: 12.5, tags: [], address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null });
    _setTestDbPlacesOverride((async () => [venue(`db/${PLACES.una}`, "park"), venue(`db/${PLACES.bar}`, "bar")]) as any);
    _injectTestCacheEntry(key, [venue("node/1", "nightclub"), venue("node/2", "cafe")] as any);
    try {
      const ids = async () => (await served([discovery], "/discovery?destination=Rome&lat=41.9&lng=12.5&radiusKm=10")).places.map((one: any) => one.id);
      await proveList(ids, "node/1", "node/2", NIGHT, DAY);
      await proveList(ids, `db/${PLACES.una}`, `db/${PLACES.bar}`, VERIFIED, ANYBODY);
    } finally { _setTestDbPlacesOverride(null as any); _clearTestCacheEntry(key); }
  });

  it("the live rail of Pulse", async () => {
    const { default: pulse } = await import("../routes/pulse.js");
    flag("hidden_gems_enabled");
    db.tables.hidden_gems![0]!.category = "bar"; db.tables.hidden_gems = db.tables.hidden_gems!.slice(0, 2);
    db.tables.rent_buddy_profiles = [{ id: "b-una", user_id: UNA, city: "Rome", admin_status: "active", categories: [] }, { id: "b-vera", user_id: VERA, city: "Rome", admin_status: "active", categories: [] }];
    const ids = async () => (await served([pulse], "/pulse/live?context=currentCity&citySlug=rome")).items.map((one: any) => one.item_id);
    await proveList(ids, GEMS.cheap, GEMS.mid, NIGHT, DAY);
    await proveList(ids, "b-una", "b-vera", VERIFIED, ANYBODY);
  });

  it("people to follow", async () => {
    const { default: follows } = await import("../routes/follows.js");
    db.tables.user_follows = [{ follower_id: UNA, following_id: ME }, { follower_id: VERA, following_id: ME }];
    const { _clearAllSeen } = await import("../lib/suggestionSeenCache.js");
    const ids = async () => { _clearAllSeen(); db.tables.user_suggestion_seen = []; return (await served([follows], "/users/suggestions")).users.map((one: any) => one.id); };
    await proveList(ids, UNA, VERA, VERIFIED, ANYBODY);
  });

  it("For You on the Wall, and not its Following list", async () => {
    const { default: wall } = await import("../routes/wall.js");
    flag("wall_enabled");
    db.tables.user_follows = [{ follower_id: ME, following_id: VERA }];
    const ids = (mode: string) => async () => (await served([wall], `/wall?mode=${mode}`)).items.map((one: any) => one.canonicalObjectId);
    await proveList(ids("for_you"), POSTS.party, POSTS.food, NIGHT, DAY);
    await save(NIGHT);
    assert.ok((await ids("following")()).includes(POSTS.party));
  });

  it("a post of For You on the Wall says what can be hidden from it; one's own and the Following list do not", async () => {
    const { default: wall } = await import("../routes/wall.js");
    flag("wall_enabled");
    db.tables.user_follows = [{ follower_id: ME, following_id: VERA }];
    const said = async (mode: string, id: string) => (await served([wall], `/wall?mode=${mode}`)).items.find((one: any) => one.canonicalObjectId === id)?.feedback;
    assert.deepEqual(await said("for_you", POSTS.food), { category: "food", hashtags: ["romafood"] });
    assert.equal(await said("for_you", POSTS.mine), undefined);
    assert.equal(await said("following", POSTS.food), undefined);
    // What it says is what works: muted by that word, the post is gone.
    await save({ list_changes: { muted_hashtags: { add: (await said("for_you", POSTS.food)).hashtags } } });
    assert.equal((await served([wall], "/wall?mode=for_you")).items.some((one: any) => one.canonicalObjectId === POSTS.food), false);
  });

  it("a video of the For You feed says it as well, and one of Following does not", async () => {
    const { default: media } = await import("../routes/mediaFeed.js");
    for (const name of ["MEDIA_FOR_YOU_ENABLED", "MEDIA_FOLLOWING_ENABLED"]) flag(name);
    db.tables.user_follows = [{ follower_id: ME, following_id: VERA }];
    for (const one of db.tables.posts!) { one.has_video = true; one.post_media = [{ id: `m-${one.id}`, post_id: one.id, media_type: "video", processing_status: "ready", moderation_status: "approved", public_url: "https://x.test/v.mp4", sort_order: 0 }]; }
    const said = async (type: string) => (await served([media], `/media/feed?mode=fullscreen&feedType=${type}`)).items.find((one: any) => one.id === POSTS.food);
    assert.deepEqual((await said("for_you")).feedback, { category: "food", hashtags: ["romafood"] });
    const followed = await said("following");
    assert.ok(followed); assert.equal("feedback" in followed, false);
  });

  it("the crew tab of Pulse is the list of the people one follows, and stays whole", async () => {
    db.tables.user_follows = [{ follower_id: ME, following_id: VERA }];
    await save(NIGHT);
    assert.ok((await http("/pulse?tab=crew")).posts.some((one: any) => one.id === POSTS.party));
  });

  it("travellers and Buddies that Compass recommends", async () => {
    db.tables.rent_buddy_profiles = [UNA, VERA].map((id) => ({ id: `b-${id.slice(-2)}`, user_id: id, city: "Rome", status: "active", admin_status: "active", verified: true, categories: ["food"], languages: [] }));
    const ids = async () => (await http("/compass/recommendations?surface=buddy")).recommendations.map((one: any) => one.data.userId);
    await proveList(ids, UNA, VERA, VERIFIED, ANYBODY);
  });
});

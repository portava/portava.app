/**
 * Compass Preferences: whom Compass suggests and whose things it lifts. HOST
 * saves the switch, and a SECOND person looks at what the server gives them.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient } from "../lib/http.js";
import { onlySuggestable, onlySuggestableResults, withPostLiftSwitchedOff } from "../lib/chosenVisibility.js";
import { getCompassProfile, clearCompassProfileCache } from "../compass/CompassProfileService.js";
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine.js";
import { currentCompassSources, hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { buildFeed, rankItemsForDiscovery } from "../compass/CompassFeedBuilder.js";
import { buildFallbackFeed } from "../compass/CompassFallbackFeedBuilder.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { clearSeen } from "../lib/suggestionSeenCache.js";
import { buildFrontLoadPayload } from "../compass/CompassFrontLoadEngine.js";
import { clearL1Cache } from "../compass/CompassCacheEngine.js";
import { generateSuggestions } from "../lib/inputAssistance/gateway.js";
import { resolvePolicy } from "../lib/inputAssistance/policyRegistry.js";
import { rankItems } from "../services/ranking/DiscoveryRankingService.js";
import { allocateFeedSlots } from "../services/ranking/FeedSlotAllocator.js";
import { buildBuddyLiveCandidates } from "../services/wall/LiveForYouService.js";
import compassRouter from "../routes/compass.js";
import compassHomeRouter, { _clearCompassHomeCache, _setTestHourUtc } from "../routes/compassHome.js";
import discoverySearchRouter from "../routes/discoverySearch.js";
import eventsRouter from "../routes/events.js";
import followsRouter from "../routes/follows.js";
import pulseRouter from "../routes/pulse.js";
import buddiesRouter from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import { choose, chooseElsewhere, HOST, look, makeWorld, THIRD, VIEWER } from "./helpers/secondPerson.js";

const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const event = (id: string, host_id: string) => ({ id, host_id, title: `Party ${id}`, description: null, category: "music", starts_at: soon(2), ends_at: soon(4), city: "Lisbon",
  country: "Portugal", visibility: "public", state: "open", going_count: 1, max_attendees: 20, show_exact_location: true, location_lat: 38.7, location_lng: -9.1, location_name: "Bar", cover_url: null, created_at: soon(-9) });
const buddy = (user_id: string, more: object = {}) => ({ id: `p-${user_id.slice(-2)}`, user_id, display_name: "B", city: "Lisbon", country: "PT", categories: ["city"], category_approvals: { city: true }, languages: [],
  status: "active", admin_status: "active", verified: true, verification_status: "verified", risk_hold: false, available_now: true, average_rating: 4, review_count: 3, completed_count: 3, ...more });
const world = (more: Record<string, any[]> = {}) => makeWorld({
  user_location_state: [{ user_id: VIEWER, city: "Lisbon", country: "Portugal" }],
  rent_buddy_profiles: [buddy(HOST), buddy(THIRD)], buddy_profiles: [buddy(HOST), buddy(THIRD)], events: [event("e-host", HOST), event("e-third", THIRD), event("e-own", VIEWER)], ...more,
});
const poolOf = async (db: any) => { clearCompassProfileCache(); return hydrateCompassItems(db, await getCompassProfile(db, VIEWER)); };
const inPool = async (db: any, type: string) => (await poolOf(db)).filter((one) => one.type === type).map((one) => one.authorId).sort();
/** One list out of what the app loads before the screen is opened. */
const preloaded = async (db: any, type: string) => {
  clearCompassProfileCache(); clearL1Cache();
  return (await buildFrontLoadPayload(db, VIEWER, null, await getCompassProfile(db, VIEWER))).tier2.find((one) => one.type === type)?.data;
};
afterEach(() => { _clearTestClient(); _clearCompassHomeCache(); _setTestHourUtc(null); });

/** Off for HOST: gone for the viewer, THIRD stays; on again: back; unreadable: nobody. */
async function followsTheSwitch(off: object, on: object, seen: (db: any) => Promise<Record<string, unknown>>, make = world) {
  const db = make(), of = async () => {
    const all = Object.entries(await seen(db)).map(([where, people]) => [where, JSON.stringify(people)] as const);
    return Object.fromEntries(all.map(([where, text]) => [where, [HOST, THIRD].filter((id) => text.includes(id) || text.includes(`p-${id.slice(-2)}`) || text.includes(id === HOST ? "e-host" : "e-third"))]));
  };
  const every = async (who: string[]) => { const now = await of(); assert.deepEqual(now, Object.fromEntries(Object.keys(now).map((where) => [where, who]))); };
  await every([HOST, THIRD]);
  await choose(db, off); await every([THIRD]);
  await choose(db, on); await every([HOST, THIRD]);
  db.unreadable.add("compass_user_preferences"); await every([]);
}

describe("Show my Buddy profile in recommendations", () => {
  const seen = async (db: any) => ({
    feed: await inPool(db, "buddy"),
    list: (await look(db, compassRouter, "/compass/recommendations?surface=buddy")).recommendations ?? [], // unreadable: an error and no list (cardsInViewRecheck.test.ts)
    pulse: (await look(db, pulseRouter, "/pulse/live?context=currentCity&citySlug=lisbon")).items?.filter((one: any) => one.item_type === "available_buddy"),
    availableNow: (await look(db, marketplaceRouter, "/rent-a-buddy/available-now?city=Lisbon")).buddies,
    top: (await look(db, marketplaceRouter, "/rent-a-buddy/cities/Lisbon/top")).buddies,
    quiz: (await look(db, marketplaceRouter, "/rent-a-buddy/match", { method: "POST", body: { city: "Lisbon" } })).results,
    shelves: (await look(db, marketplaceRouter, "/rent-a-buddy/sections?city=Lisbon")).sections, cityPage: (await look(db, buddiesRouter, "/rent-a-buddy/search", { method: "POST", body: { city: "Lisbon", perPage: 8, suggested: true } })).buddies ?? [], // unreadable: an error and no list
    preloaded: await preloaded(db, "top_buddies"),
    typing: await onlySuggestableResults(db, VIEWER, [HOST, THIRD].map((id) => ({ type: "buddies", id }))),
  });
  it("off: Compass suggests this Buddy nowhere", () => followsTheSwitch({ rent_buddy_discoverable: false }, { rent_buddy_discoverable: true }, seen));

  it("no Buddy is suggested anywhere while Rent a Buddy is switched off, or its switch cannot be read", async () => {
    const people = async (db: any) => Object.fromEntries(Object.entries(await seen(db)).map(([where, list]) => { const text = JSON.stringify(list ?? null); return [where, [HOST, THIRD].filter((id) => text.includes(id) || text.includes(`p-${id.slice(-2)}`)).length]; }));
    const every = async (db: any, count: number) => { const now = await people(db); assert.deepEqual(now, Object.fromEntries(Object.keys(now).map((where) => [where, count]))); };
    await every(world(), 2);
    const switches = (enabled?: boolean) => ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "rent_buddy_enabled"].flatMap((flag) => flag !== "rent_buddy_enabled" ? [{ flag, enabled: true }] : enabled === undefined ? [] : [{ flag, enabled }]);
    await every(world({ feature_flags: switches(true) }), 2);
    for (const enabled of [false, undefined]) await every(world({ feature_flags: switches(enabled) }), 0);
    const db = world(), from = (db as any).from, unread = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    (db as any).from = (table: string) => { const query = from(table); return table !== "feature_flags" ? query : new Proxy(query, { get: (at, key) => key !== "select" ? at[key] : (...columns: unknown[]) => {
      const rows = at.select(...columns); return new Proxy(rows, { get: (one, name) => name !== "eq" ? one[name] : (column: string, value: unknown) => value === "rent_buddy_enabled" ? { maybeSingle: async () => unread, single: async () => unread } : one.eq(column, value) }); } }); };
    await every(db, 0);
    assert.deepEqual(await inPool(db, "event"), [HOST, THIRD, VIEWER].sort(), "everything else stays");
  });

  it("the wall says 'Buddy around' only for one who may be recommended", async () => {
    const db = world({ rent_buddy_profiles: [buddy(HOST)] });
    const around = async () => (await buildBuddyLiveCandidates(db, [{ placeId: "x", city: "Lisbon" } as any], { rabEnabled: true })).length;
    assert.equal(await around(), 1);
    await choose(db, { rent_buddy_discoverable: false });
    assert.equal(await around(), 0);
  });

  it("off: still in the marketplace list, on the own page, and for the other switches nothing changes", async () => {
    const db = world(); await choose(db, { rent_buddy_discoverable: false });
    assert.deepEqual((await look(db, buddiesRouter, "/buddies")).buddies.map((one: any) => one.userId).sort(), [HOST, THIRD]);
    assert.equal((await look(db, buddiesRouter, "/rent-a-buddy/buddies/p-b1")).buddy?.userId, HOST); assert.deepEqual((await look(db, buddiesRouter, "/rent-a-buddy/search", { method: "POST", body: { city: "Lisbon" } })).buddies.map((one: any) => one.userId).sort(), [HOST, THIRD]);
    const other = world(); await choose(other, { visibility_sub_controls: { recommend_crew: false, recommend_events: false, show_in_nearby: false, boost_buddy_profile: false, wider_post_reach: false } });
    assert.deepEqual(await inPool(other, "buddy"), [HOST, THIRD]);
  });
});

describe("those who are left out leave no hole", () => {
  const off = Array.from({ length: 25 }, (_, n) => `00000000-0000-4000-8000-0000000001${n + 10}`);
  const make = () => world({
    rent_buddy_profiles: [...off, HOST].map((id) => buddy(id)), events: [...off, HOST].map((id) => event(`e-${id}`, id)),
    compass_user_preferences: off.map((user_id) => ({ user_id, rent_buddy_discoverable: false, visibility_sub_controls: { recommend_events: false } })),
  });
  it("the shelves of the marketplace read on until they are full", async () => {
    const db = make(), people = (list: any[]) => list.map((one) => one.userId);
    assert.deepEqual(people((await look(db, marketplaceRouter, "/rent-a-buddy/available-now")).buddies), [HOST]);
    assert.deepEqual(people((await look(db, marketplaceRouter, "/rent-a-buddy/cities/Lisbon/top")).buddies), [HOST]);
    assert.deepEqual(people((await look(db, marketplaceRouter, "/rent-a-buddy/sections")).sections.find((one: any) => one.key === "available_now").buddies), [HOST]);
    db.tables.compass_user_preferences = [];
    assert.equal((await look(db, marketplaceRouter, "/rent-a-buddy/available-now")).buddies.length, 20, "and are no longer than before");
    assert.equal((await look(db, marketplaceRouter, "/rent-a-buddy/sections")).sections.find((one: any) => one.key === "available_now").buddies.length, 10);
  });
  it("so does what Pulse ranks", async () => {
    const db = make();
    await look(db, pulseRouter, "/pulse");
    const ranked = () => [...new Set(db.tables.rank_events!.filter((row) => ["event", "buddy"].includes(row.content_type)).map((row) => row.item_id))].sort();
    assert.deepEqual(ranked(), [HOST, `e-${HOST}`].sort());
    db.tables.rank_events = []; db.tables.events!.find((e) => e.id === `e-${HOST}`)!.host_id = null;
    await look(db, pulseRouter, "/pulse");
    assert.deepEqual(ranked(), [HOST], "without its host an event is offered to nobody new");
  });
});

describe("Recommend my events to others", () => {
  const seen = async (db: any) => {
    _clearCompassHomeCache(); _setTestHourUtc(20);
    const home = await look(db, compassHomeRouter, "/compass/home");
    return {
      feed: (await inPool(db, "event")).filter((id) => id !== VIEWER),
      soon: home.startingSoon, tonight: home.tonightVibe,
      ask: await executeCompassTool(db, VIEWER, await getCompassProfile(db, VIEWER), "search_events", { city: "Lisbon" }),
      group: await executeCompassTool(db, VIEWER, await getCompassProfile(db, VIEWER), "get_group_recommendation", { kind: "events", city: "Lisbon" }),
      preloaded: await preloaded(db, "top_events"),
      assist: await generateSuggestions(db, { context: "global_search", policy: resolvePolicy("global_search")!, text: "party", userId: VIEWER, limit: 20, lat: null, lng: null, city: null }),
      typing: (await look(db, discoverySearchRouter, "/discovery/suggest?q=party")).groups?.filter((g: any) => g.type === "events"),
      trip: (await look(db, eventsRouter, `/events/near-trip/${TRIP}`)).events,
    };
  };
  const TRIP = "00000000-0000-4000-8000-0000000000d1";
  const make = () => world({ trips: [{ id: TRIP, title: "T", destination_city: "Lisbon", owner_id: VIEWER, status: "active", start_date: null, end_date: null }], trip_members: [{ trip_id: TRIP, user_id: VIEWER, role: "owner", status: "accepted" }] });
  const on = (recommend_events: boolean) => ({ visibility_sub_controls: { recommend_events } });

  it("off: not suggested anywhere", () => followsTheSwitch(on(false), on(true), seen, make));

  it("off: the page, the search and somebody who goes still have it; the host sees their own", async () => {
    const db = make(); await choose(db, on(false)); await choose(db, on(false), VIEWER);
    assert.ok((await inPool(db, "event")).includes(VIEWER), "the own event stays for its host");
    assert.ok(JSON.stringify(await look(db, discoverySearchRouter, "/discovery/search?q=party&type=events")).includes("e-host"));
    db.tables.event_rsvps = [{ event_id: "e-host", user_id: VIEWER, status: "going" }];
    assert.ok(JSON.stringify(await look(db, discoverySearchRouter, "/discovery/suggest?q=party")).includes("e-host"));
  });

  it("near a trip, an event they already go to stays, whoever switched it off", async () => {
    const db = make(), near = async () => (await look(db, eventsRouter, `/events/near-trip/${TRIP}`)).events.map((one: any) => one.id).filter((id: string) => id !== "e-own").sort();
    await choose(db, on(false));
    await choose(db, { hidden_categories: ["music"] }, VIEWER);
    assert.deepEqual(await near(), []);
    db.tables.event_rsvps = [{ event_id: "e-host", user_id: VIEWER, status: "going" }, { event_id: "e-third", user_id: VIEWER, status: "cant_go" }];
    assert.deepEqual(await near(), ["e-host"]);
  });

  it("a home that is still in the cache does not show it any more", async () => {
    const db = make(); _setTestHourUtc(20);
    const home = async () => JSON.stringify(await look(db, compassHomeRouter, "/compass/home"));
    assert.ok((await home()).includes("e-host"));
    db.tables.events!.push(event("e-later", THIRD));
    assert.ok(!(await home()).includes("e-later"), "it does come from the cache");
    chooseElsewhere(db, { visibility_sub_controls: { recommend_events: false } });
    const after = await home();
    assert.ok(!after.includes("e-host") && after.includes("e-third"));
  });
  it("an event whose host deleted the account is not offered from a cache either", async () => {
    const db = make(), left = () => { db.tables.events!.find((e) => e.id === "e-host")!.host_id = null; }; _setTestHourUtc(20); _clearCompassHomeCache();
    const home = async () => JSON.stringify(await look(db, compassHomeRouter, "/compass/home"));
    assert.ok((await home()).includes("e-host"));
    left();
    const after = await home();
    assert.ok(!after.includes("e-host") && after.includes("e-third"));
  });
});

describe("Recommend me for Trip Crew", () => {
  const on = (recommend_crew: boolean) => ({ visibility_sub_controls: { recommend_crew } });
  const seen = async (db: any) => ({
    travelers: (await look(db, compassRouter, "/compass/recommendations?surface=traveler")).recommendations,
    suggested: (clearSeen(VIEWER), (await look(db, followsRouter, "/users/suggestions")).users),
    fallback: (await buildFallbackFeed(db, VIEWER, { currentCity: "Lisbon" } as any, "test")).sections.find((s) => s.name === "basic_discovery")?.items ?? [],
  });
  const make = () => world({ compass_active_user_scores: [HOST, THIRD].map((user_id) => ({ user_id, active_user_score: 50, boost_eligible: true })) });
  it("off: not suggested as a companion", () => followsTheSwitch(on(false), on(true), seen, make));
});

describe("a feed page that is still in the cache of somebody else", () => {
  const page = (...items: object[]) => ({ sections: [{ items: items.map((item) => ({ item })) }] });
  const buddyItem = { type: "buddy", id: HOST, authorId: HOST, isVerified: true };
  const post = { id: "post-1", author_id: HOST, content: "hi", visibility: "public", status: "active", post_status: "published", canonical_place_id: null };
  const postItem = { type: "post", id: post.id, authorId: HOST, contentBody: "hi" };
  const lifted = { ...postItem, activeVisibilityBoost: 3 };

  it("is not served once the Buddy or the lift in it was switched off", async () => {
    for (const [items, columns] of [
      [[buddyItem], { rent_buddy_discoverable: false }], [[lifted], { visibility_sub_controls: { wider_post_reach: false } }],
      [[{ ...buddyItem, isFairExposureBoosted: true }], { visibility_sub_controls: { boost_buddy_profile: false } }],
    ] as const) {
      const db = world({ posts: [post] });
      assert.equal(await currentCompassSources(db as any, VIEWER, page(...items)), true);
      chooseElsewhere(db, columns);
      assert.equal(await currentCompassSources(db as any, VIEWER, page(...items)), false, JSON.stringify(columns));
      db.tables.compass_user_preferences = [];
      db.unreadable.add("compass_user_preferences");
      assert.equal(await currentCompassSources(db as any, VIEWER, page(...items)), false, "unread");
    }
    const db = world({ posts: [post] }); chooseElsewhere(db, { visibility_sub_controls: { wider_post_reach: false } });
    assert.equal(await currentCompassSources(db as any, VIEWER, page(postItem)), true, "an unlifted post stays");
  });
});

describe("the two lifts", () => {
  const score = (userId: string) => ({ userId, boostVisibilityEnabled: true, trustMultiplier: 1, boostEligible: true, tier: "city_ambassador_candidate" }) as any;
  const item = (type: string, authorId: string) => ({ id: `${type}-${authorId.slice(-2)}`, type, authorId, targetUserId: authorId, visibilityScope: "public", isVerified: true, qualityScore: 5,
    buddyStatus: "active", authorJoinedAt: soon(-24), createdAt: soon(-1), contentBody: "x" }) as any;
  const kinds = [["post", { wider_post_reach: false }, { wider_post_reach: true }], ["buddy", { boost_buddy_profile: false }, { boost_buddy_profile: true }]] as const;

  it("off: the item stays in the feed, without boost and without the place for newcomers; on again: both back", async () => {
    for (const [type, off, on] of kinds) {
      const db = world(), profile = await getCompassProfile(db as any, VIEWER), items = [item(type, HOST), item(type, THIRD)];
      const context = buildCompassContext(profile, defaultSignals(profile, 12));
      const overrides = () => ({ authorScores: new Map([HOST, THIRD].map((id) => [id, score(id)])), boostWithheld: new Set<string>(), skipActiveRewards: true });
      const lifts = async () => {
        const feed = (await buildFeed(items, profile, context, db as any, null, overrides())).sections.find((s) => s.name === "for_you")!.items;
        const discovery = await rankItemsForDiscovery(items, profile, context, db as any, overrides());
        return [feed, discovery].map((list) => list.map((r: any) => [r.item.id, r.item.activeVisibilityBoost ?? 0, r.item.isFairExposureBoosted ?? false]).sort());
      };
      const both = (host: unknown[]) => { const list = [[`${type}-b1`, ...host], [`${type}-b2`, 5, true]]; return [list, list]; };
      assert.deepEqual(await lifts(), both([5, true]), type);
      await choose(db, { visibility_sub_controls: off }); assert.deepEqual(await lifts(), both([0, false]), `${type} off`);
      await choose(db, { visibility_sub_controls: on }); assert.deepEqual(await lifts(), both([5, true]), `${type} on`);
      db.unreadable.add("compass_user_preferences");
      assert.deepEqual((await lifts())[0], [[`${type}-b1`, 0, false], [`${type}-b2`, 0, false]], `${type} unread`);
    }
  });

  it("the ranker of Pulse and the Wall gives no activity boost, and changes nothing else", async () => {
    for (const [type, off] of [...kinds, ["postcard", { wider_post_reach: false }]] as const) {
      const db = world(), now = Date.now();
      const inputs = [HOST, THIRD].map((creatorId) => ({ itemId: `i-${creatorId.slice(-2)}`, itemType: type, creatorId, createdAt: soon(-1), tags: [], completeness: 1 }) as any);
      const viewer = { viewerId: VIEWER, travelStyles: [], preferredLanguages: [], preferredCities: [], followedCreatorIds: new Set(), mutedCreatorIds: new Set(), blockedCreatorIds: new Set(), seenItemIds: new Set() } as any;
      const ranked = async () => (await rankItems(inputs, "pulse", viewer, db as any, { flags: { ACTIVITY_DISCOVERY_BOOST_ENABLED: true }, liftWithheld: new Set(), fatiguedCreators: new Set(), underexposureStatus: new Map(),
        activityScores: new Map([HOST, THIRD].map((id) => [id, { score: 100, spam_penalty: 0 } as any])) }, { nowMs: now })).sort((a, b) => (a.itemId < b.itemId ? -1 : 1)).map((r) => r.components);
      const [before] = await ranked();
      assert.ok(before!.activityBoost > 0, type);
      await choose(db, { visibility_sub_controls: off });
      const [host, third] = await ranked();
      assert.deepEqual([host, third!.activityBoost], [{ ...before, activityBoost: 0 }, before!.activityBoost], type);
    }
  });

  it("no reserved place in the feed, and none in Watch", async () => {
    const pool = [1, 2, 3, 4, 5, 6].map((n) => ({ item: { id: `i${n}`, type: "post", authorId: n === 6 ? HOST : `a${n}`, activeVisibilityBoost: n === 6 ? 5 : 0 }, finalScore: 10 - n }) as any);
    const order = (unliftedItemIds: Set<string>) => allocateFeedSlots(pool, { relevance: 50, activeCreator: 50, underexposed: 0, newUser: 0, exploration: 0 } as any,
      { surface: "compass", liftWithheldAuthorIds: new Set(), unliftedItemIds }).map((r) => r.item.id);
    assert.notEqual(order(new Set()).at(-1), "i6");
    assert.equal(order(new Set(["i6"])).at(-1), "i6");
    const db = world(); await choose(db, { visibility_sub_controls: { wider_post_reach: false } });
    assert.deepEqual([...await withPostLiftSwitchedOff(db as any, new Set(["x"]), [HOST, THIRD])].sort(), [HOST, "x"].sort());
  });

  it("the quiz ranks a featured Buddy or an ambassador by the match alone", async () => {
    for (const more of [{ featured: true }, { city_ambassador: true, buddy_level: "city_ambassador" }]) {
      const db = world({ rent_buddy_profiles: [buddy(HOST, { ...more, average_rating: 3, buddy_level: (more as any).buddy_level ?? "elite" }), buddy(THIRD, { buddy_level: "elite", average_rating: 3.2 })] });
      const quiz = async () => (await look(db, marketplaceRouter, "/rent-a-buddy/match", { method: "POST", body: { city: "Lisbon" } })).results;
      assert.deepEqual((await quiz()).map((one: any) => one.userId), [HOST, THIRD]);
      await choose(db, { visibility_sub_controls: { boost_buddy_profile: false } });
      const now = await quiz();
      assert.deepEqual(now.map((one: any) => one.userId), [THIRD, HOST]);
      assert.equal(now[1].scoreBreakdown.buddyLevel, now[0].scoreBreakdown.buddyLevel);
    }
  });

  it("the marketplace search ranks a new or featured Buddy without the extra points", async () => {
    const db = world({ rent_buddy_profiles: [buddy(HOST, { featured: true, average_rating: 1 }), buddy(THIRD, { average_rating: 5 })] });
    const first = async () => (await look(db, buddiesRouter, "/buddies")).buddies.map((one: any) => one.userId);
    assert.deepEqual(await first(), [HOST, THIRD]);
    await choose(db, { visibility_sub_controls: { boost_buddy_profile: false } });
    assert.deepEqual(await first(), [THIRD, HOST]);
  });
});

it("a switch that is off counts, whatever the main switch says", async () => {
  const db = world({ compass_active_user_scores: [{ user_id: HOST, boost_visibility_enabled: false }] });
  await choose(db, { visibility_sub_controls: { recommend_events: false } });
  assert.deepEqual(await inPool(db, "event"), [VIEWER, THIRD].sort());
});

it("an unread switch of Rent a Buddy offers no Buddy and says that it was not read; switched off says nothing", async () => {
  const ask = async (market: "on" | "off" | "no row" | "error" | "throws", kinds: string[]) => {
    const db = world(), from = (db as any).from;
    if (market === "off" || market === "no row") db.tables.feature_flags = market === "off" ? [{ flag: "rent_buddy_enabled", enabled: false }] : [];
    if (market === "error" || market === "throws") (db as any).from = (table: string) => {
      if (table !== "feature_flags") return from(table);
      if (market === "throws") throw new Error("connection lost");
      const unread: any = { select: () => unread, eq: () => unread, maybeSingle: async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) };
      return unread;
    };
    let told = 0;
    const left = await onlySuggestable(db as any, VIEWER, kinds, (type) => ({ type, personId: HOST }), () => { told++; });
    return [left, told];
  };
  const all = ["buddy", "event"];
  assert.deepEqual(await ask("on", all), [all, 0]);
  for (const market of ["off", "no row"] as const) assert.deepEqual(await ask(market, all), [["event"], 0], market);
  for (const market of ["error", "throws"] as const) {
    assert.deepEqual(await ask(market, all), [["event"], 1], market);
    assert.deepEqual(await ask(market, ["event"]), [["event"], 0], `${market}: nobody asked about a Buddy`);
  }
});

it("accounts that could not be read offer no Buddy and say so; one closed or broken account leaves out only itself", async () => {
  const ask = async (accounts: "fine" | "down" | "closed") => {
    const db = world(), from = (db as any).from;
    if (accounts === "closed") db.tables.profiles!.find((one) => one.id === HOST)!.account_status = "banned";
    // Only the read of the accounts: the ages come from the same table.
    if (accounts === "down") (db as any).from = (table: string) => { const query = from(table); return table !== "profiles" ? query : new Proxy(query, { get: (at, key) => key !== "select" ? at[key] : (columns: string) =>
      columns.includes("user_account_states") ? { in: async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) } : at.select(columns) }); };
    let told = 0;
    return [await onlySuggestable(db as any, VIEWER, [HOST, THIRD], (personId) => ({ type: "buddy", personId }), () => { told++; }), told];
  };
  assert.deepEqual(await ask("fine"), [[HOST, THIRD], 0]);
  assert.deepEqual(await ask("closed"), [[THIRD], 0]);
  assert.deepEqual(await ask("down"), [[], 1]);
});

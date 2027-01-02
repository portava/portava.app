/**
 * Lists that show what somebody added or wrote, and forgot a question that the other lists ask: is that person in a block with
 * the reader, did the reader mute them, is their account closed? One place, trip, circle, event and post by ANNA, read by BEN.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/authorsOfSuggestedPlaces.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, day, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";
import { rankSharedMomentsForViewer } from "../lib/discoveryCandidates/outputKinds.js";
import { generateRecommendations, getRecommendations } from "../services/airport/LayoverRecommendationService.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { checkPostMentions, enrichPostSpans } from "../routes/postEntityMentions.js";

const ANNA = person(1), BEN = person(2), CARL = person(3);
const HERS = idOf("d", 1), NOBODYS = idOf("d", 2), HIS = idOf("d", 3), TRIP = idOf("e", 1), OWN_TRIP = idOf("e", 2), CIRCLE = idOf("e", 3), EVENT = idOf("e", 4), POST = idOf("b", 1), MOMENT = idOf("b", 2), TAG = idOf("c", 1);
const AIRPORT = {
  id: idOf("c", 2), iataCode: "LIS", name: "Lisbon Airport", city: "Lisbon", country: "Portugal", countryCode: "PT", timezone: "Europe/Lisbon", lat: 38.77, lng: -9.13,
  domesticBufferMin: 60, domesticBufferMax: 90, internationalBufferMin: 120, internationalBufferMax: 180, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20, verified: false,
};
const session = (userId: string) => ({
  id: idOf("c", 3), userId, airportId: AIRPORT.id, tripId: null, arrivalTime: at(0), departureTime: at(12), boardingTime: null, layoverMinutes: 720, flightType: "international", immigrationRequired: false, checkedBags: false,
  loungeAccess: false, wantsToLeave: true, comfortLevel: "moderate", vibeChips: [], manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null, canonicalCityId: null, shareCityStatus: false, returnReminderAt: null,
  status: "active", createdAt: at(0), updatedAt: at(0),
});
let w: ReadersWorld, routes: Routes;
before(async () => { routes = await serveRoutes(["pulse", "trips-expansion", "tags", "hashtags", "airport"]); });
after(() => routes.close());

function world() {
  w = readersWorld({ anna: ANNA, ben: BEN, carl: CARL }, ["shared_moments_enabled", "live_places_enabled", "place_days_enabled", "external_places_enabled"]);
  for (const table of ["blocks", "user_mutes", "places", "external_place_references", "trip_members", "circles", "circle_memberships", "events", "event_rsvps", "event_roles", "posts", "post_media", "tags", "post_entity_mentions", "user_follows",
    "compass_user_profiles", "profile_privacy_settings", "layover_recommendations", "layover_events", "shared_moments", "shared_moment_memberships"]) w.tables[table] ??= [];
  const place = (id: string, submitted_by: string | null, name: string) => ({
    id, submitted_by, name, city: "Lisbon", category: "food", place_type: "cafe", blurb: "Ask for the corner table", image_url: null, rating: 4, lat: 38.72, lng: -9.14, neighborhood: null, verified: true,
    status: "active", saved_count: 1, osm_id: null, canonical_location_id: null, created_at: at(-90),
  });
  w.add("discovery_places", place(HERS, ANNA, "Harbour hers"), place(NOBODYS, null, "Harbour nobodys"), place(HIS, BEN, "Harbour his"));
  w.add("trips",
    { id: TRIP, owner_id: ANNA, title: "Harbour trip", visibility: "public", status: "planning", destination_city: "Lisbon", destination_country: "Portugal", show_destination_city: true, end_date: day(9), timezone: null },
    { id: OWN_TRIP, owner_id: BEN, title: "Own trip", visibility: "private", status: "planning", destination_city: "Lisbon", destination_country: "Portugal", show_destination_city: true, end_date: day(9), timezone: null });
  w.add("circles", { id: CIRCLE, owner_id: ANNA, name: "Harbour circle", visibility: "public" });
  w.add("events", { id: EVENT, host_id: ANNA, title: "Harbour dinner", visibility: "public", state: "open", location_name: null, location_lat: null, location_lng: null, starts_at: at(30), ends_at: at(33), circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null });
  w.add("posts", { id: POST, author_id: ANNA, content: "Harbour post #harbour", visibility: "public", status: "active", post_status: "published", published_at: at(-20), created_at: at(-20), media_urls: [], like_count: 0, comment_count: 0, location_privacy_mode: "show_now" });
  w.add("hashtags", { id: TAG, slug: "harbour", name: "harbour", is_blocked: false });
  for (const [n, [source_type, source_id]] of ([["post", POST], ["profile", ANNA], ["discovery_place", HERS], ["discovery_place", NOBODYS], ["trip", TRIP], ["circle", CIRCLE], ["event", EVENT]] as const).entries())
    w.add("hashtag_usage", { id: idOf("f", n + 1), hashtag_id: TAG, source_type, source_id, created_at: at(-n - 1) });
  const shared_moments = { id: MOMENT, owner_id: ANNA, title: "Harbour lights", description: null, status: "active", join_policy: "invite_only", city: null, place_id: null, created_at: at(-9), updated_at: at(-9) };
  w.add("shared_moments", shared_moments);
  for (const [user_id, role] of [[ANNA, "owner"], [BEN, "member"]]) w.add("shared_moment_memberships", { moment_id: MOMENT, user_id, role, status: "accepted", created_at: at(-9), updated_at: at(-9), shared_moments });
}

type List = () => Promise<string[]>;
const list = (path: string, key: string, one: (x: any) => string = (x) => x.id): List => async () => {
  const r = await routes.call("ben", path);
  assert.equal(r.status, 200, `${path}: ${r.text}`);
  return r.body[key].map(one).sort();
};
const nearby = list(`/api/trips/${OWN_TRIP}/nearby-places`, "places");
const cards = list("/api/pulse?city=Lisbon", "placeCards", (x) => x.placeId);
const mention = (type: string) => async () => { const r = await routes.call("ben", `/api/tags/suggestions?q=${type === "user" ? "an" : "harbour"}`); assert.equal(r.status, 200, r.text); return r.body.suggestions.filter((s: any) => s.type === type).map((s: any) => s.id).sort(); };
const tagged = (tab: string) => list(`/api/hashtags/harbour/feed?tab=${tab}`, "items");
const layover: List = async () => {
  const made = await generateRecommendations(w.client as any, AIRPORT as any, session(BEN) as any);
  assert.ok(made.ok, JSON.stringify(made));
  return made.recommendations.map((card: any) => card.title).filter((title: string) => title.startsWith("Harbour")).sort();
};
const moments: List = async () => {
  const r = await rankSharedMomentsForViewer(w.client, { userId: BEN, city: null, followedIds: [], interests: [] } as any, { enabled: true });
  assert.ok(r.status === "ranked" || r.status === "empty", JSON.stringify(r));
  return r.items.map((m) => m.id);
};

const block = (from: string, to: string) => () => w.block(from, to);
const mute = () => w.add("user_mutes", { id: idOf("f", 90), muter_id: BEN, muted_id: ANNA, created_at: at(-1) });
const muteOfAnother = () => w.add("user_mutes", { id: idOf("f", 91), muter_id: CARL, muted_id: ANNA, created_at: at(-1) });
const deactivated = () => { w.profile(ANNA).account_status = "deactivated"; };
const suspended = () => { w.profile(ANNA).user_account_states = [{ state: "suspended", expires_at: at(50) }]; };

/** `open`: what BEN gets while nothing is wrong. `left`: what is left when ANNA's things are closed to him. */
const holds = async (told: List, open: string[], left: string[], muted: string[]) => {
  const sorted = (x: string[]) => [...x].sort();
  world(); assert.deepEqual(await told(), sorted(open), "control");
  world(); muteOfAnother(); assert.deepEqual(await told(), sorted(open), "somebody else's mute changes nothing");
  for (const [why, change] of Object.entries({ "the reader blocked": block(BEN, ANNA), "the reader is blocked": block(ANNA, BEN), "a closed account": deactivated, "a suspended account": suspended })) {
    world(); change(); assert.deepEqual(await told(), sorted(left), why);
  }
  world(); mute(); assert.deepEqual(await told(), sorted(muted), "muted");
};

describe("places that the app suggests", () => {
  const all = [HERS, NOBODYS, HIS], without = [NOBODYS, HIS], titles = ["Harbour hers", "Harbour his", "Harbour nobodys"];
  it("the place cards of Pulse", () => holds(cards, all, without, without));
  it("the places near a trip", () => holds(nearby, all, without, without));
  it("the places for a layover", () => holds(layover, titles, titles.slice(1), titles.slice(1)));
  it("a place somebody types in a mention stays when they are only muted", () => holds(mention("place"), all, without, all));

  it("the places near a trip do not say who added them", async () => {
    world();
    const r = await routes.call("ben", `/api/trips/${OWN_TRIP}/nearby-places`);
    assert.ok(!r.text.includes("submitted_by") && !r.text.includes(ANNA), r.text);
  });

  it("a question that could not be asked closes the places somebody added and is said", async () => {
    for (const table of ["blocks", "user_mutes"]) {
      world(); w.tables.discovery_places = w.tables.discovery_places!.filter((p) => p.id !== HIS); w.readErrors[table] = { code: "57014", message: "timeout" };
      assert.equal((await routes.call("ben", `/api/trips/${OWN_TRIP}/nearby-places`)).status, 503, table);
      assert.deepEqual(await layover(), ["Harbour nobodys"], table);
    }
    world(); w.readErrors.user_mutes = { code: "57014", message: "timeout" };
    const r = await routes.call("ben", "/api/pulse?city=Lisbon");
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.placeCards.map((c: any) => c.placeId).sort(), [NOBODYS, HIS].sort());
    assert.deepEqual(r.body.failedSources, ["place_cards"]);
  });
});

/** The places that Compass finds in a conversation, for BEN alone and for his circle with CARL. */
describe("places that Compass suggests in a conversation", () => {
  const all = [HERS, NOBODYS, HIS], without = [NOBODYS, HIS];
  const asked = async (tool: string, args: Record<string, unknown>) => {
    w.add("circles", { id: idOf("e", 9), owner_id: BEN, name: "Ours", visibility: "private" });
    w.add("circle_memberships", { user_id: BEN, other_id: CARL, status: "accepted" });
    return await executeCompassTool(w.client as any, BEN, { userId: BEN, blockedUserIds: [], blockerUserIds: [], mutedUserIds: [] } as any, tool, { city: "Lisbon", ...args }) as any;
  };
  const tools: [string, () => Promise<any>][] = [
    ["a search", () => asked("search_places", { limit: 10 })],
    ["a recommendation for the group", () => asked("get_group_recommendation", { circleName: "Ours", kind: "places", limit: 10 })],
  ];
  const ids = (r: any): string[] => { assert.ok(Array.isArray(r.candidates), JSON.stringify(r)); return r.candidates.map((c: any) => c.id).sort(); };
  for (const [name, ask] of tools) {
    it(`${name}: by who added them`, () => holds(async () => ids(await ask()), all, without, without));
    it(`${name}: not one that was taken down or waits for review, and not who added one`, async () => {
      for (const status of ["removed", "pending", "flagged"]) {
        world(); w.tables.discovery_places!.find((p) => p.id === NOBODYS)!.status = status;
        const r = await ask();
        assert.deepEqual(ids(r), [HERS, HIS].sort(), status);
        assert.ok(!JSON.stringify(r).includes("submitted_by") && !JSON.stringify(r).includes(ANNA), JSON.stringify(r));
      }
    });
    it(`${name}: says that it is unavailable when a question could not be asked`, async () => {
      world(); w.readErrors.user_mutes = { code: "57014", message: "timeout" };
      const r = await ask();
      assert.deepEqual([r.candidates, r.info], [[], "Place search unavailable right now."]);
    });
  }
  // One place, asked for by its id. Who is only muted stays: the reader asks for this very place.
  const byId: [string, string, (id: string) => Promise<any>, (r: any) => string | null, any][] = [
    ["the details of a place", "info", (placeId) => asked("get_place_details", { placeId }), (r) => r.place?.id ?? null, "Place not found."],
    ["adding a place to a trip", "error", (placeId) => {
      if (!w.tables.trip_members!.length) w.add("trip_members", { trip_id: OWN_TRIP, user_id: BEN, role: "owner", status: "accepted" });
      return asked("add_to_trip", { tripId: OWN_TRIP, placeId });
    }, (r) => r.proposal?.placeId ?? null, "Place not found — only real catalog places can be proposed."],
  ];
  for (const [name, says, ask, idIn, notThere] of byId) {
    it(`${name}: by who added it`, () => holds(async () => {
      const got = [];
      for (const id of all) {
        const r = await ask(id), found = idIn(r);
        if (found) { assert.equal(found, id); got.push(id); } else assert.equal(r[says], notThere, JSON.stringify(r));
        assert.ok(!JSON.stringify(r).includes("submitted_by") && !JSON.stringify(r).includes(ANNA), JSON.stringify(r));
      }
      return got.sort();
    }, all, without, all));
    it(`${name}: not one that was taken down or waits for review`, async () => {
      for (const status of ["removed", "pending", "flagged"]) {
        world(); w.tables.discovery_places!.find((p) => p.id === NOBODYS)!.status = status;
        const r = await ask(NOBODYS);
        assert.deepEqual([idIn(r), r[says]], [null, notThere], status);
      }
    });
    it(`${name}: a question that could not be asked is no "not found"`, async () => {
      world(); w.readErrors.blocks = { code: "57014", message: "timeout" };
      const r = await ask(HERS);
      assert.equal(idIn(r), null);
      assert.match(r[says], /unreadable right now — this is temporary/);
      assert.equal(idIn(await ask(NOBODYS)), NOBODYS, "nobody has to be asked about");
    });
  }
  // The history of a place is the traveler's own Memories there, and beside them what the catalog says of the place now.
  describe("the history that the traveler has with a place", () => {
    const visited = (placeId: string) => asked("memory_get_place_history", { placeId, city: undefined });
    const been = () => all.forEach((place_id, n) => w.add("memories", {
      id: idOf("a", 70 + n), owner_id: BEN, title: "Our lunch", caption: null, visibility: "private", allowed_user_ids: [], hidden_user_ids: [], state: "published", trip_id: null, event_id: null, place_id,
      canonical_location_id: null, starts_at: at(-50), ends_at: at(-49), created_at: at(-48), updated_at: at(-48), location_city: "Lisbon", location_country: "Portugal",
    }));
    const NOT_THERE = /^No catalog place was resolved/, THERE = /^No live record could be confirmed as this place/;
    /** The visits are there whatever became of the place; the name and what is known of it now only while it is open to them. */
    const named = async (id: string): Promise<string | null> => {
      if (!w.tables.memories?.length) been();
      const r = await visited(id);
      assert.deepEqual([r.visit_count, r.visits[0].title.includes("Our lunch")], [1, true], JSON.stringify(r));
      assert.match(r.current_world.reason, r.place_name === null ? NOT_THERE : THERE);
      assert.ok(!JSON.stringify(r).includes("submitted_by") && !JSON.stringify(r).includes(ANNA), JSON.stringify(r));
      return r.place_name;
    };
    it("by who added it: the visits stay, the place is not named", () => holds(async () => {
      const got: string[] = [];
      for (const id of all) { const name = await named(id); if (name) got.push(name); }
      return got.sort();
    }, ["Harbour hers", "Harbour his", "Harbour nobodys"], ["Harbour his", "Harbour nobodys"], ["Harbour hers", "Harbour his", "Harbour nobodys"]));
    it("one that was taken down or waits for review: the visits stay, the place is not named", async () => {
      for (const status of ["removed", "pending", "flagged"]) {
        world(); w.tables.discovery_places!.find((p) => p.id === NOBODYS)!.status = status;
        assert.equal(await named(NOBODYS), null, status);
      }
    });
    it("a question that could not be asked is said, and is no \"no such place\"", async () => {
      world(); been(); w.readErrors.blocks = { code: "57014", message: "timeout" };
      const r = await visited(HERS);
      assert.deepEqual([r.place_name, r.visit_count], [null, 1]);
      assert.match(r.current_world.reason, /could not be read/);
      assert.equal(await named(NOBODYS), "Harbour nobodys", "nobody has to be asked about");
    });
  });
  it("for the group: not a place of somebody whom another member blocked", async () => {
    world(); w.block(CARL, ANNA);
    assert.deepEqual(ids(await tools[1]![1]()), [NOBODYS, HIS].sort());
  });
});

describe("the mention picker", () => {
  it("still finds a person who is only muted, and nobody whose account is closed", () => holds(mention("user"), [ANNA], [], [ANNA]));
  it("offers neither the person nor the place when blocks cannot be read", async () => {
    world(); w.readErrors.blocks = { code: "57014", message: "timeout" };
    assert.deepEqual(await mention("user")(), []);
    assert.deepEqual(await mention("place")(), [NOBODYS, HIS].sort());
  });
});

/** CARL named the place in a post and saved the link. BEN reads the post: his questions about ANNA count, as in the picker. */
describe("a place that a post links to", () => {
  const post = { id: POST, author_id: CARL, content: "@Harbour hers and @Harbour nobodys", location_privacy_mode: "none" };
  const req = { log: { warn() {} } } as any;
  const linked: List = async () => {
    w.add("post_entity_mentions", { post_id: POST, start_char: 0, end_char: 13, event_id: null, place_id: HERS }, { post_id: POST, start_char: 18, end_char: 34, event_id: null, place_id: NOBODYS });
    return (await enrichPostSpans(w.client as any, req, [post], BEN))[POST]!.tags.map((tag) => tag.id).sort();
  };
  const page: List = async () => {
    const answers = await Promise.all([HERS, NOBODYS].map(async (id) => ({ id, r: await routes.call("ben", `/api/tags/places/${id}`) })));
    for (const { r } of answers) assert.ok(r.status === 200 || r.status === 404, r.text);
    return answers.filter(({ r }) => r.status === 200).map(({ id }) => id);
  };

  it("is no link when the person who added it is behind a block or closed", () => holds(linked, [HERS, NOBODYS], [NOBODYS], [HERS, NOBODYS]));
  it("and its own answer is that it is not there", () => holds(page, [HERS, NOBODYS], [NOBODYS], [HERS, NOBODYS]));

  it("cannot be named in a new post either", async () => {
    const check = (id: string, name: string) => checkPostMentions(w.client as any, req, BEN, { content: name, entityMentions: [{ type: "place", id, startChar: 0, endChar: name.length }] } as any);
    world(); assert.equal(await check(HERS, "@Harbour hers"), "ok", "control");
    world(); w.block(ANNA, BEN);
    assert.deepEqual([await check(HERS, "@Harbour hers"), await check(NOBODYS, "@Harbour nobodys")], ["invalid", "ok"]);
  });

  it("is withheld, and its answer the retryable one, when that could not be asked", async () => {
    const timeout = { code: "57014", message: "timeout" };
    for (const [what, breaks] of Object.entries({
      blocks: () => { w.readErrors.blocks = timeout; },
      accounts: () => { // only the list of them: the reader's own account is read on the way in
        const from = w.client.from.bind(w.client);
        (w.client as any).from = (table: string) => {
          const read: any = from(table), select = read.select.bind(read);
          if (table === "profiles") read.select = (...columns: any[]) => Object.assign(select(...columns), { in: () => Promise.resolve({ data: null, error: timeout }) });
          return read;
        };
      },
    })) {
      world(); breaks();
      assert.ok(!(await linked()).includes(HERS), what);
      const r = await routes.call("ben", `/api/tags/places/${HERS}`);
      assert.deepEqual([r.status, r.body?.error], [503, "degraded_unavailable"], what);
    }
  });
});

describe("the page of a hashtag", () => {
  for (const [tab, id] of [["recent", POST], ["top", POST], ["people", ANNA], ["trips", TRIP], ["circles", CIRCLE], ["events", EVENT]] as const) it(tab, () => holds(tagged(tab), [id], [], []));
  it("places", () => holds(tagged("places"), [HERS, NOBODYS], [NOBODYS], [NOBODYS]));

  it("keeps a trip and a circle that the reader is in, muted or not", async () => {
    world(); mute(); w.add("trip_members", { trip_id: TRIP, user_id: BEN, status: "accepted", role: "member" }); w.add("circle_memberships", { user_id: ANNA, other_id: BEN, created_at: at(-9) });
    assert.deepEqual([await tagged("trips")(), await tagged("circles")()], [[TRIP], [CIRCLE]]);
  });

  it("goes on after a page whose things were left out", async () => {
    world(); mute();
    const r = await routes.call("ben", "/api/hashtags/harbour/feed?tab=people&limit=1");
    assert.deepEqual([r.body.items, r.body.hasMore], [[], true]);
  });

  it("answers that it could not load, never that there is nothing", async () => {
    world(); w.readErrors.user_mutes = { code: "57014", message: "timeout" };
    for (const tab of ["recent", "people", "places", "trips", "circles", "events"]) assert.equal((await routes.call("ben", `/api/hashtags/harbour/feed?tab=${tab}`)).status, 503, tab);
  });
});

/** Ideas for a layover are kept and served again: what became of the author since then counts, not what was true when they were made. */
describe("the stored ideas for a layover", () => {
  const titles = ["Harbour hers", "Harbour his", "Harbour nobodys"];
  /** Makes and keeps the ideas in the world as it was before anything happened between ANNA and BEN. */
  const kept = async () => {
    const { blocks, user_mutes } = w.tables, anna = { ...w.profile(ANNA) };
    w.tables.blocks = []; w.tables.user_mutes = []; Object.assign(w.profile(ANNA), { account_status: "active", user_account_states: [] });
    assert.deepEqual(await layover(), titles, "the ideas that are kept");
    for (const [n, row] of w.tables.layover_recommendations!.entries()) { row.id ??= idOf("f", 100 + n); row.status ??= "active"; } // the defaults of the table
    Object.assign(w.tables, { blocks, user_mutes }); Object.assign(w.profile(ANNA), anna);
  };
  const takenDown = (status = "removed") => { w.tables.discovery_places!.find((p) => p.id === HERS)!.status = status; };
  const read = () => getRecommendations(w.client as any, session(BEN).id, BEN);
  const stored: List = async () => {
    await kept();
    const got = await read();
    assert.ok(got.ok, JSON.stringify(got));
    assert.equal(got.pairingCards.length, got.recommendations.length, "the cards and their pairing go together");
    assert.ok(got.recommendations.some((card) => card.insideAirport), "what names no place stays");
    return got.recommendations.map((card) => card.title).filter((title) => title.startsWith("Harbour")).sort();
  };

  it("leave out the place of somebody who is blocked, muted or closed by now", () => holds(stored, titles, titles.slice(1), titles.slice(1)));

  it("are a failed read, not a list, when a question could not be asked", async () => {
    for (const table of ["blocks", "user_mutes", "profiles", "discovery_places"]) {
      world(); await kept(); w.readErrors[table] = { code: "57014", message: "timeout" };
      assert.equal((await read()).ok, false, table);
    }
  });

  it("a place that is gone, or was taken down since, is not suggested", async () => {
    for (const change of [
      () => { w.tables.discovery_places = w.tables.discovery_places!.filter((p) => p.id !== HERS); },
      ...["removed", "rejected", "pending"].map((status) => () => { takenDown(status); }),
    ]) {
      world(); await kept(); change();
      const got = await read();
      assert.ok(got.ok); assert.ok(got.recommendations.some((card) => card.title === "Harbour nobodys"));
      assert.ok(!got.recommendations.some((card) => card.title === "Harbour hers"), JSON.stringify(w.tables.discovery_places!.find((p) => p.id === HERS)));
    }
  });

  /** Staff hold a place in `places`; the row in `discovery_places` keeps saying "active". The two are joined by the link or by the number in OpenStreetMap. */
  const CANON = idOf("d", 40), hers = () => w.tables.discovery_places!.find((p) => p.id === HERS)!;
  const canonical = (moderation_status: string) => { w.tables.places = [{ id: CANON, name: "Harbour hers", moderation_status, merged_into_place_id: null }]; };
  const JOINED: Record<string, () => void> = {
    "by its link": () => { hers().canonical_location_id = CANON; },
    "by its number in OpenStreetMap": () => { hers().osm_id = "node/77"; w.add("external_place_references", { id: idOf("f", 70), provider: "osm", provider_place_id: "node/77", place_id: CANON }); },
  };
  for (const [how, join] of Object.entries(JOINED)) {
    it(`a place that staff hold is suggested neither anew nor again, joined ${how}`, async () => {
      world(); canonical("visible"); join();
      assert.deepEqual(await layover(), titles, "control: not held");
      canonical("withheld");
      assert.deepEqual(await layover(), titles.slice(1), "anew");
      world(); canonical("visible"); join();
      assert.deepEqual(await stored(), titles, "control: not held");
      world(); canonical("visible"); join(); await kept(); canonical("withheld");
      const got = await read();
      assert.ok(got.ok, JSON.stringify(got));
      assert.deepEqual(got.recommendations.map((card) => card.title).filter((title) => title.startsWith("Harbour")).sort(), titles.slice(1), "again");
    });
  }
  it("a hold that could not be read is not \"no hold\"", async () => {
    world(); await kept(); w.readErrors.places = { code: "57014", message: "timeout" };
    assert.equal((await read()).ok, false);
    assert.deepEqual(await layover(), []);
  });

  it("nor can one of them be put into a plan", async () => {
    const add = async (change: () => void) => {
      world(); w.add("feature_flags", ...["airport_mode_enabled", "layover_plans_enabled"].map((flag) => ({ flag, enabled: true })));
      w.tables.layover_plan_stops = [];
      w.add("layover_sessions", { id: session(BEN).id, user_id: BEN, airport_id: AIRPORT.id, trip_id: null, arrival_time: at(0), departure_time: at(12), boarding_time: null, layover_minutes: 720, flight_type: "international", immigration_required: false, checked_bags: false,
        lounge_access: false, wants_to_leave: true, comfort_level: "moderate", vibe_chips: [], status: "active", created_at: at(0), updated_at: at(0) });
      await kept(); change();
      const card = w.tables.layover_recommendations!.find((row) => row.title === "Harbour hers")!;
      Object.assign(card, { inside_airport: true, activity_time_min: 45 }); // the way into the city and an idea without a duration are other questions of this route
      const r = await routes.call("ben", `/api/airport/sessions/${session(BEN).id}/stops/from-recommendation`, "POST", { recommendationId: card.id });
      return [r.status, r.body?.error, w.tables.layover_plan_stops!.length];
    };
    assert.deepEqual(await add(() => {}), [409, "conflict", 0], "control: the next question is with which snapshot the idea came, and none is named here");
    for (const change of [block(BEN, ANNA), block(ANNA, BEN), mute, deactivated, suspended, takenDown, () => { canonical("withheld"); JOINED["by its link"]!(); }]) assert.deepEqual(await add(() => change()), [404, "not_found", 0]);
    assert.deepEqual(await add(() => { w.readErrors.blocks = { code: "57014", message: "timeout" }; }), [503, "degraded_unavailable", 0]);
  });
});

describe("shared moments that Discovery recommends", () => {
  it("leave with their owner", () => holds(moments, [MOMENT], [], []));
  it("are unavailable, not empty, when the mutes cannot be read", async () => {
    world(); w.readErrors.user_mutes = { code: "57014", message: "timeout" };
    const r = await rankSharedMomentsForViewer(w.client, { userId: BEN, city: null, followedIds: [], interests: [] } as any, { enabled: true });
    assert.deepEqual([r.status, r.unavailable], ["unavailable", "user_mutes"]);
  });
});

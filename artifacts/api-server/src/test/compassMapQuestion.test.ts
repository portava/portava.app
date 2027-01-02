/**
 * Compass on the map, asked over the real route: GET /compass/recommendations?surface=map&q=…
 * What a question means is tested in compassQuestion.test.ts; here is what somebody then gets.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient } from "../lib/http.js";
import { currentCompassSources } from "../compass/CompassItemHydrator.js";
import compassRouter from "../routes/compass.js";
import { HOST, look, makeWorld, person, THIRD, VIEWER } from "./helpers/secondPerson.js";

type Row = Record<string, any>;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
let number = 100;

const place = (name: string, category = "places", more: Row = {}): Row => ({
  id: uuid(number++), name, category, place_type: "traveler_pick", city: "Lisbon", status: "active", rating: 4, submitted_by: null, created_at: soon(-2),
  lat: 38.7, lng: -9.1, neighborhood: null, blurb: null, header_image_url: null, image_url: null, ...more,
});
const gem = (name: string, more: Row = {}): Row => ({
  id: uuid(number++), name, description: null, category: "viewpoint", city: "Lisbon", country: "Portugal", submitted_by: HOST, created_at: soon(-2), status: "active",
  sensitivity_level: "public", visibility: "public", moderation_status: null, vibe_tags: [], price_range: null, canonical_place_id: null,
  latitude: 38.71, longitude: -9.13, approx_latitude: 38.7, approx_longitude: -9.1, ...more,
});
const event = (title: string, more: Row = {}): Row => ({
  id: uuid(number++), host_id: HOST, title, description: null, category: "Music", starts_at: soon(3), ends_at: soon(5), city: "Lisbon", country: "Portugal",
  visibility: "public", state: "open", going_count: 1, max_attendees: 20, tags: [], show_exact_location: true, location_lat: 38.72, location_lng: -9.14,
  location_name: "Park", cover_url: null, created_at: soon(-9), ...more,
});

/** `ilike` without a pattern, `imatch`, `lt` and `range`, which the shared database lets through; and which tables were read. */
function world(tables: Record<string, Row[]> = {}) {
  const db: any = makeWorld({
    user_location_state: [{ user_id: VIEWER, city: "Lisbon", country: "Portugal", source: "gps", permission_status: "granted" }], compass_user_preferences: [],
    canonical_locations: [{ name: "Tokyo", kind: "city", search_key: "tokyo" }],
    discovery_places: [place("Time Out Market", "food"), place("Ramen Lab", "food"), place("Lux", "nightlife"), place("Ichiran Ramen", "food", { city: "Tokyo" })],
    events: [event("Fado night"), event("Tokyo jazz", { city: "Tokyo" })], hidden_gems: [gem("Secret garden")], ...tables,
  });
  const from = db.from, read: string[] = [];
  const exact = (b: any, table: string, part: [number, number] = [0, Infinity]): any => new Proxy(b, { get(at, key) {
    if (key === "then") return (done: any, failed: any) => at.then((r: any) => (Array.isArray(r.data) ? { ...r, data: r.data.slice(...part) } : r)).then(done, failed);
    if (key === "range") return (first: number, last: number) => exact(at, table, [first, last + 1]);
    const only = (column: string, fits: (held: string) => boolean) => exact(at.in(column, (db.tables[table] ?? []).map((row: Row) => row[column]).filter((held: string | null) => held != null && fits(held))), table, part);
    if (key === "ilike") return (column: string, value: string) => only(column, (held) => held.toLowerCase() === value.toLowerCase());
    if (key === "filter") return (column: string, operator: string, value: string) => { assert.equal(operator, "imatch"); const pattern = new RegExp(value, "i"); return only(column, (held) => pattern.test(held)); };
    if (key === "lt") return (column: string, value: string) => only(column, (held) => held < value);
    return typeof at[key] !== "function" ? at[key] : (...args: unknown[]) => { const r = at[key](...args); return r instanceof Promise ? r : exact(r, table, part); };
  } });
  db.from = (table: string) => { read.push(table); return exact(from(table), table); };
  return Object.assign(db, { read });
}
const ask = async (db: any, q: string, more = "&city=Lisbon&limit=20", surface = "map") =>
  look(db, compassRouter, `/compass/recommendations?surface=${surface}&q=${encodeURIComponent(q)}${more}`);
const titles = (answer: any): string[] => answer.recommendations.map((one: any) => one.title);
afterEach(() => _clearTestClient());
const SETTINGS = { use_location: true, use_chosen_city: true, use_trip_data: true, use_saved_items: true, use_history: true, show_buddy_recommendations: true,
  show_people_recommendations: true, allow_smart_notifications: true, onboarding_completed: false, onboarding_completed_at: null, updated_at: soon(-9) };

describe("Compass on the map answers what is asked", () => {
  it("only the kind that is asked for", async () => {
    const db = world();
    const events = await ask(db, "Events near me");
    assert.deepEqual([titles(events), events.question.kinds], [["Fado night"], ["event"]]);
    const gems = await ask(db, "Hidden gems nearby");
    assert.deepEqual([titles(gems), gems.question.kinds, gems.recommendations[0].reason], [["Secret garden"], ["hidden_gem"], "Hidden gem"]);
  });

  it("only what has the words, also far behind in a long list", async () => {
    const many = Array.from({ length: 1_200 }, (_, n) => place(`Spot ${n}`));
    const answer = await ask(world({ discovery_places: [...many, place("Ramen Lab", "food")] }), "ramen");
    assert.deepEqual(titles(answer), ["Ramen Lab"]);
    assert.deepEqual(answer.question, { kinds: [], neverOnMap: [], city: "Lisbon", cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: true, withoutPlace: 0, heldBack: null });
    assert.equal(answer.recommendations[0].reason, "Food");
  });

  it("bars: as many as are asked for, not the quarter that the feed allows", async () => {
    const bars = Array.from({ length: 9 }, (_, n) => place(`Bar ${n}`, "nightlife"));
    assert.equal(titles(await ask(world({ discovery_places: [...bars, place("Museum")] }), "bars")).length, 9);
  });

  it("the clearest match first, whatever the ranking likes better", async () => {
    const rows = [place("Noodles", "food", { blurb: "Like ramen", rating: 5 }), place("Ramen Lab", "food", { rating: 1 })];
    assert.deepEqual(titles(await ask(world({ discovery_places: rows }), "ramen")), ["Ramen Lab", "Noodles"]);
  });

  it("of more matches than it can weigh, it leaves out the least clear ones and not the last ones", async () => {
    const clubs = Array.from({ length: 80 }, (_, n) => place(`Club ${n}`, "nightlife"));
    const others = Array.from({ length: 500 }, (_, n) => place(`Spot ${n}`)); // so that the last one comes with the second read
    assert.equal(titles(await ask(world({ discovery_places: [...clubs, ...others, place("Bar Aurora", "nightlife")] }), "bars"))[0], "Bar Aurora");
  });

  it("nothing has the word: an empty answer that says where it looked, and no other things", async () => {
    const answer = await ask(world(), "planetarium");
    assert.deepEqual([titles(answer), answer.question.city], [[], "Lisbon"]);
  });

  it("Buddies, friends and trips are not on the map: it says so and reads no source", async () => {
    for (const [q, never] of [["Find a Buddy", "buddy"], ["Where are my friends?", "people"], ["Trips this weekend", "trip"]] as const) {
      const db = world(), answer = await ask(db, q);
      assert.deepEqual([titles(answer), answer.question.neverOnMap], [[], [never]], q);
      assert.deepEqual(db.read.filter((table: string) => /^(?:events|discovery_places|hidden_gems|posts|rent_buddy_profiles|buddy_profiles)$/.test(table)), [], q);
    }
  });

  it("looks at what a public page says, and serves no more than before", async () => {
    const db = world({ hidden_gems: [gem("Old mill", { description: "A small waterfall behind it", neighborhood: "Alfama" })], events: [event("Friday quartet", { description: "Live jazz" })] });
    for (const [q, title] of [["waterfall", "Old mill"], ["hidden gems in Alfama", "Old mill"], ["jazz", "Friday quartet"]] as const) {
      const answer = await ask(db, q);
      assert.deepEqual([titles(answer), answer.question.everyWord], [[title], true], q);
      assert.doesNotMatch(JSON.stringify(answer), /behind it|Live jazz|description|neighborhood/, q);
    }
  });

  it("what is not wanted is not there, and a kind that is not wanted is not read", async () => {
    const db = world({ discovery_places: [place("Mar Seafood", "food"), place("Trattoria", "food")] });
    assert.deepEqual(titles(await ask(db, "restaurants without seafood")), ["Trattoria"]);
    db.read.length = 0;
    const answer = await ask(db, "no events please");
    assert.deepEqual([titles(answer).includes("Fado night"), answer.question.kinds, db.read.includes("events")], [false, ["place", "hidden_gem"], false]);
  });

  it("a question in no particular direction gets places, gems and events", async () => {
    assert.deepEqual(titles(await ask(world(), "What should I do?")).sort(), ["Fado night", "Lux", "Ramen Lab", "Secret garden", "Time Out Market"]);
  });
});

describe("where and when", () => {
  it("looks in the city that the question names", async () => {
    const answer = await ask(world(), "ramen in Tokyo");
    assert.deepEqual([titles(answer), answer.question.city, answer.question.cityNamed], [["Ichiran Ramen"], "Tokyo", true]);
    assert.equal(answer.recommendations[0].city, "Tokyo");
  });
  it("finds a city in the other spellings of its name", async () => {
    const db = world({ discovery_places: [place("House of Lechon", "food", { city: "Cebu" }), place("Cà phê Muối", "food", { city: "Đà Nẵng", blurb: "coffee" })], events: [event("Beach party", { city: "Cebu City" })] });
    assert.deepEqual(titles(await ask(db, "Somewhere to eat", "&city=Cebu%20City&limit=20")), ["House of Lechon"]);
    assert.deepEqual(titles(await ask(db, "events", "&city=Cebu&limit=20")), ["Beach party"]);
    const coffee = await ask(db, "coffee in da nang");
    assert.deepEqual([titles(coffee), coffee.question.city], [["Cà phê Muối"], "Đà Nẵng"]);
  });
  it("and the city of an event, but not of one that is not public", async () => {
    const at = async (more: Row) => (await ask(world({ events: [event("Porto jazz", { city: "Porto", ...more })] }), "events in Porto")).question;
    assert.deepEqual([(await at({})).city, (await at({})).unknownPlace], ["Porto", null]);
    for (const more of [{ visibility: "private" }, { state: "draft" }]) assert.deepEqual([(await at(more)).city, (await at(more)).unknownPlace], ["Lisbon", "Porto"]);
  });
  it("the row \"Open on map\" of a search brings the whole name of the city along", async () => {
    const { buildOpenOnMapRow } = await import("../lib/inputAssistance/searchActions.js"), { resolvePolicy } = await import("../lib/inputAssistance/policyRegistry.js");
    const cityOf = (type: string, locationPreview: string) => new URL(`http://app${(buildOpenOnMapRow({ id: "p1", type, title: "Ramen Lab", locationPreview, metadata: { lat: 1, lng: 2 } } as never,
      "global_search", { ...resolvePolicy("global_search")!, fieldId: "discovery.search" }, "1") as any).destination.route}`).searchParams.get("city");
    for (const city of ["Lisbon", "El Nido, Palawan", "Washington, D.C."]) assert.equal(cityOf("places", city), city);
    assert.deepEqual([cityOf("events", "Lisbon, Portugal"), cityOf("events", "Washington, D.C., USA"), cityOf("events", "Portugal")], ["Lisbon", "Washington, D.C.", null]);
  });
  it("but not for a traveler who switched chosen cities off", async () => {
    const db = world({ compass_settings: [{ user_id: VIEWER, ...SETTINGS, use_chosen_city: false }] });
    const answer = await ask(db, "ramen in Tokyo");
    assert.deepEqual([titles(answer), answer.question.city, answer.question.everyWord, answer.question.mayChooseCity], [["Ramen Lab"], "Lisbon", false, false]);
  });
  it("an event of another city is no answer, also when this one has none or none is known", async () => {
    assert.deepEqual(titles(await ask(world({ events: [event("Tokyo jazz", { city: "Tokyo" })] }), "events")), []);
    const nowhere = await ask(world({ user_location_state: [], profiles: [{ id: VIEWER, account_status: "active" }, { id: HOST, account_status: "active" }] }), "events", "");
    assert.deepEqual([titles(nowhere), nowhere.question.city], [[], null]);
  });
  it("a map that shows a place without a known city is not answered with the home of the traveler", async () => {
    const there = await ask(world(), "ramen", "&cityUnknown=1&limit=20");
    assert.deepEqual([titles(there), there.question.city], [[], null]);
    assert.deepEqual(titles(await ask(world(), "ramen in Tokyo", "&cityUnknown=1&limit=20")), ["Ichiran Ramen"], "but a city that the question names is");
    assert.deepEqual(titles(await ask(world(), "ramen", "&limit=20")), ["Ramen Lab"]);
    const off = world({ compass_settings: [{ user_id: VIEWER, ...SETTINGS, use_chosen_city: false }] });
    assert.deepEqual(titles(await ask(off, "ramen", "&cityUnknown=1&limit=20")), ["Ramen Lab"], "nor for somebody who lets Compass look only where they are");
  });
  it("only events of the time that is asked for", async () => {
    const db = world({ events: [event("Now"), event("In ten days", { starts_at: soon(240), ends_at: soon(242) })] });
    assert.deepEqual(titles(await ask(db, "events next weekend")).includes("Now"), false);
    assert.deepEqual(titles(await ask(db, "events")).sort(), ["In ten days", "Now"]);
  });
  it("a day is one of the city that is asked about, and not of the phone", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T12:00:00Z") });
    const at = (name: string, starts_at: string) => event(name, { city: "Tokyo", starts_at, ends_at: new Date(Date.parse(starts_at) + 3_600_000).toISOString() });
    const db = world({
      discovery_places: [place("Ichiran Ramen", "food", { city: "Tokyo", lat: 35.68, lng: 139.76 })], canonical_locations: [{ name: "Tokyo", kind: "city", search_key: "tokyo", lat: 35.68, lng: 139.76 }],
      events: [at("Morning there", "2027-01-01T23:00:00Z"), at("Two days on", "2027-01-02T23:00:00Z")],
    });
    for (const q of ["events tomorrow in Tokyo", "events tomorrow"]) assert.deepEqual(titles(await ask(db, q, "&city=Tokyo&limit=20&tzOffsetMinutes=-480")), ["Morning there"], q);
  });
  it("one that is far ahead is found, and one that is on, which no other list of Compass has", async () => {
    const db = world({ events: [event("Spring fair", { starts_at: soon(24 * 75), ends_at: soon(24 * 75 + 2) }), event("Street party", { starts_at: soon(-1), ends_at: soon(2) }), event("Yesterday", { starts_at: soon(-26), ends_at: soon(-24) })] });
    assert.deepEqual(titles(await ask(db, "spring fair")), ["Spring fair"]);
    assert.deepEqual(titles(await ask(db, "what's happening right now")), ["Street party", "Spring fair"]);
    const page = (more: Row) => ({ sections: [{ items: [{ item: { type: "event", id: db.tables.events[1].id, authorId: HOST, data: {
      title: "Street party", startsAt: db.tables.events[1].starts_at, endsAt: db.tables.events[1].ends_at, city: "Lisbon", locationName: "Park", headerImageUrl: null, lat: 38.72, lng: -9.14 } } }] }], ...more });
    assert.equal(await currentCompassSources(db, VIEWER, page({ withWhatIsOn: true })), true);
    assert.equal(await currentCompassSources(db, VIEWER, page({})), false);
  });
});

describe("what it may show", () => {
  it("a gem stands where the map shows it, and only a public one is there at all", async () => {
    const guarded = ["approximate", "friends_only", "protected"].map((sensitivity_level) => gem(`gem ${sensitivity_level}`, { sensitivity_level }));
    const answer = await ask(world({ hidden_gems: [gem("Secret garden"), ...guarded, gem("gone", { status: "hidden" })] }), "hidden gems");
    assert.deepEqual(answer.recommendations.map((one: any) => [one.title, one.data.lat, one.data.lng]), [["Secret garden", 38.71, -9.13]]);
  });
  it("the other Compass lists still name a gem without its place", async () => {
    const answer = await ask(world(), "hidden gems", "&city=Lisbon&limit=20", "for_you");
    const held = answer.recommendations.find((one: any) => one.title === "Secret garden");
    assert.ok(held);
    assert.deepEqual([held.data.lat, answer.question], [undefined, undefined]);
  });
  it("a gem that moved between the two reads is not served at its old place", async () => {
    const db = world(), served = (lat: number) => ({ sections: [{ items: [{ item: { authorId: HOST, type: "hidden_gem", id: `gem:${db.tables.hidden_gems[0].id}`, data: { id: db.tables.hidden_gems[0].id, name: "Secret garden", city: "Lisbon", lat, lng: -9.13 } } }] }] });
    assert.equal(await currentCompassSources(db, VIEWER, served(38.71)), true);
    assert.equal(await currentCompassSources(db, VIEWER, served(38.99)), false);
  });
  it("what has no place to show is counted and not served", async () => {
    const db = world({ events: [event("Fado night"), event("House party", { show_exact_location: false })], discovery_places: [place("Fado bar", "nightlife", { lat: null, lng: null })] });
    const answer = await ask(db, "fado or party");
    assert.deepEqual([titles(answer), answer.question.withoutPlace], [["Fado night"], 2]);
    assert.equal(JSON.stringify(answer).includes("House party"), false);
  });
  it("what somebody blocked, or a closed account, put there leaves the room to the others", async () => {
    const theirs = (count: number) => Array.from({ length: count }, (_, n) => place(`Ramen ${n}`, "food", { submitted_by: THIRD, rating: 5 })), last = place("Ramen Lab", "food", { rating: 1 });
    const blocked = world({ discovery_places: [...theirs(130), last], blocks: [{ blocker_id: VIEWER, blocked_id: THIRD }], user_blocks: [{ blocker_id: VIEWER, blocked_id: THIRD }] });
    const closed = world({ discovery_places: [...theirs(70), last], profiles: [person(VIEWER), person(HOST), person(THIRD, { account_status: "banned" })] });
    assert.deepEqual(titles(await ask(closed, "ramen")), ["Ramen Lab"]);
    assert.deepEqual(titles(await ask(blocked, "ramen")), ["Ramen Lab"]);
  });
  it("an event that is full is on the map, so it is no answer that there is none", async () => {
    for (const state of ["full", "waitlist"]) {
      const answer = await ask(world({ events: [event("Fado night", { state, going_count: 20, max_attendees: 20 })] }), "fado night");
      assert.deepEqual([titles(answer), answer.question.everyWord], [["Fado night"], true], state);
    }
  });
  it("a city or an area is as unknown as without them, when all there is belongs to somebody who is not shown", async () => {
    const where = async (tables: Record<string, Row[]>, q: string) => { const { city, cityNamed, unknownPlace } = (await ask(world(tables), q)).question; return [city, cityNamed, unknownPlace]; };
    const blocks = [{ blocker_id: THIRD, blocked_id: VIEWER }], closed = [person(VIEWER), person(HOST), person(THIRD, { account_status: "banned" })];
    const theirs = { events: [event("Porto jazz", { city: "Porto", host_id: THIRD })] }, area = { discovery_places: [place("Adega", "food", { neighborhood: "Zumba Hill", submitted_by: THIRD })] };
    const open = [person(VIEWER), person(HOST), person(THIRD)];
    assert.deepEqual(await where({ ...theirs, profiles: open }, "events in Porto"), ["Porto", true, null]);
    for (const hidden of [{ blocks, user_blocks: blocks, profiles: open }, { profiles: closed }] as Record<string, Row[]>[]) {
      assert.deepEqual(await where({ ...theirs, ...hidden }, "events in Porto"), ["Lisbon", false, "Porto"]);
      assert.deepEqual(await where({ ...area, ...hidden }, "food in Zumba Hill"), ["Lisbon", false, "Zumba Hill"]);
    }
    assert.equal((await where({ ...area, profiles: open }, "food in Zumba Hill"))[2], null);
  });
  it("a broad question asks the database no more when many people stand behind the answers", async () => {
    const people = Array.from({ length: 60 }, (_, n) => uuid(500 + n)), by = (id: string, n: number) => place(`Spot ${n}`, "food", { submitted_by: id });
    const reads = async (owner: (n: number) => string) => {
      const db = world({ discovery_places: people.map((_, n) => by(owner(n), n)), profiles: [person(VIEWER), person(HOST), ...people.map((id) => person(id))] });
      assert.equal(titles(await ask(db, "What should I do?")).length, 20);
      return db.read.length;
    };
    assert.equal(await reads((n) => people[n]!), await reads(() => HOST));
  });
  it("a place that can be shown is not pushed out by many that cannot", async () => {
    const hidden = Array.from({ length: 130 }, (_, n) => place(`Ramen ${n}`, "food", { lat: null, lng: null, rating: 5 }));
    assert.deepEqual(titles(await ask(world({ discovery_places: [...hidden, place("Noodle bar", "food", { blurb: "ramen", rating: 1 })] }), "ramen")), ["Noodle bar"]);
  });
  it("no more of one kind are ranked than before, however many answer", async () => {
    const db = world({ discovery_places: Array.from({ length: 90 }, (_, n) => place(`Ramen ${n}`, "food", { lat: null, lng: null })) });
    assert.equal((await ask(db, "ramen")).question.withoutPlace, 60);
  });
  it("what somebody waved away stays away", async () => {
    const db = world(), [, ramen] = db.tables.discovery_places;
    db.tables.compass_user_preferences.push({ user_id: VIEWER, ignored_item_ids: [`place:${ramen.id}`] });
    const answer = await ask(db, "ramen");
    assert.deepEqual([titles(answer), answer.question.everyWord], [["Time Out Market"], false]); // the other place to eat, as the closest
  });
});

describe("what is held back", () => {
  const hides = (more: Row) => ({ compass_user_preferences: [{ user_id: VIEWER, ignored_item_ids: [], ...more }] });
  it("what somebody hid from suggestions still comes when they ask for it", async () => {
    const db = world(hides({ hidden_categories: ["nightlife", "food"] }));
    assert.deepEqual(titles(await ask(db, "bars")), ["Lux"]);
    assert.deepEqual(titles(await ask(db, "ramen")), ["Ramen Lab"], "also by a dish");
    assert.deepEqual(titles(await ask(db, "What should I do?")).sort(), ["Fado night", "Secret garden"], "and not when they do not");
  });
  it("says that the traveler's own settings keep it back, and not that there is nothing", async () => {
    const answer = await ask(world({ ...hides({ hidden_categories: ["nightlife"] }), discovery_places: [place("Lux", "nightlife")] }), "lux");
    assert.deepEqual([titles(answer), answer.question.heldBack], [[], "choices"]);
    const nothing = await ask(world(hides({ hidden_categories: ["nightlife"] })), "planetarium");
    assert.deepEqual([titles(nothing), nothing.question.heldBack], [[], null]);
  });
  it("says so for a Safe Return that is on", async () => {
    const on = { safe_return_sessions: [{ id: uuid(90), user_id: VIEWER, status: "active", started_at: soon(-1), expires_at: soon(3), created_at: soon(-1) }] };
    const answer = await ask(world(on), "bars");
    assert.deepEqual([titles(answer), answer.question.heldBack], [[], "safe_return"]);
    assert.equal((await ask(world(), "bars")).question.heldBack, null);
  });
  it("settings that could not be read are told as unread, and blamed on nobody", async () => {
    const db = world({ discovery_places: [place("Lux", "nightlife")] }); db.unreadable.add("compass_user_preferences");
    const answer = await ask(db, "bars");
    assert.equal(answer.question?.heldBack ?? null, null);
    assert.ok(/choices|degraded/.test(JSON.stringify(answer)));
  });
});

describe("what could not be read", () => {
  it("is no empty answer", async () => {
    for (const source of ["discovery_places", "blocks", "user_mutes", "compass_settings"]) {
      const db = world(); db.unreadable.add(source);
      const answer = await ask(db, "ramen");
      assert.equal(answer.recommendations, undefined, source);
      assert.equal(answer.error?.code ?? answer.code ?? answer.error, "degraded_unavailable", source);
    }
  });
  it("is told beside what was found", async () => {
    const db = world(); db.unreadable.add("hidden_gems");
    const answer = await ask(db, "What should I do?");
    assert.ok(titles(answer).includes("Ramen Lab"));
    assert.ok(JSON.stringify(answer).includes("hidden_gems"));
  });
});

describe("everything else stays as it was", () => {
  it("another surface does not use the words, and the map without a question has the general list", async () => {
    const search = await ask(world(), "ramen", "&city=Lisbon&limit=20", "for_you");
    assert.ok(titles(search).includes("Time Out Market"));
    const open = await look(world(), compassRouter, "/compass/recommendations?surface=map&city=Lisbon&limit=20");
    assert.ok(titles(open).includes("Time Out Market"));
    assert.equal(open.question, undefined);
  });
  it("no list calls an ordinary place a hidden gem", async () => {
    const answer = await ask(world(), "ramen", "&city=Lisbon&limit=20", "for_you");
    for (const one of answer.recommendations) if (one.type === "place") assert.doesNotMatch(one.reason, /gem/i);
  });
});

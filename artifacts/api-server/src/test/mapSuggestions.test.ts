/**
 * The Compass Preferences page and the map: what somebody hid leaves the pins
 * that Rumazi suggests, on every read; what is theirs, asked for or a person
 * stays; a second viewer sees no difference.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import { compassPreferencesPatchSchema } from "../lib/compassChoices.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import mapProjectionRouter, { _clearProtectedZoneCache } from "../routes/mapProjection.js";
import mapTemporalRouter from "../routes/mapProjectionTemporal.js";
import mapSearchRouter from "../routes/mapSearch.js";
import { makeChoicesDb } from "./helpers/choicesDb.js";

const ME = "00000000-0000-4000-8000-0000000000c1", OTHER = "00000000-0000-4000-8000-0000000000c2";
const VERA = "00000000-0000-4000-8000-0000000000a1", LOW = "00000000-0000-4000-8000-0000000000a3";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
type Row = Record<string, any>;

const GEM = { view: uuid(31), bar: uuid(32), lux: uuid(33), low: uuid(34) };
const EVENT = { museum: uuid(11), club: uuid(12), wine: uuid(13) };
const PLACE = { bar: uuid(21), cafe: uuid(22), park: uuid(23) };
const TRIP = uuid(91);
/** Apart from each other, so that nothing is grouped at street zoom. */
const at = (n: number) => ({ lat: 41.9 + n * 0.001, lng: 12.5 + n * 0.001 });

function world() {
  const gem = (id: string, n: number, category: string, more: Row = {}): Row => ({
    id, name: `gem ${n}`, category, city: "Rome", country: "IT", latitude: at(n).lat, longitude: at(n).lng, submitted_by: VERA, status: "active",
    sensitivity_level: "public", visibility: "public", moderation_status: null, vibe_tags: ["quiet"], price_range: null, created_at: soon(-2), updated_at: soon(-2), ...more,
  });
  const event = (id: string, n: number, title: string, category: string, more: Row = {}): Row => ({
    id, host_id: VERA, title, category, tags: [], starts_at: soon(3), ends_at: soon(5), visibility: "public", state: "open",
    location_lat: at(n).lat, location_lng: at(n).lng, show_exact_location: true, ...more,
  });
  const place = (id: string, n: number, name: string, category: string): Row => ({
    id, name, primary_category: category, city: "Rome", latitude: at(n).lat, longitude: at(n).lng, status: "active", moderation_status: "visible", merged_into_place_id: null,
  });
  return makeChoicesDb({
    feature_flags: ["map_projection_enabled", "map_search_enabled"].map((flag) => ({ flag, enabled: true })),
    profiles: [ME, OTHER, VERA, LOW].map((id) => ({ id, account_status: "active", verified: true })),
    trust_profiles: [{ user_id: LOW, overall_score: 20 }],
    hidden_gems: [gem(GEM.view, 1, "viewpoint"), gem(GEM.bar, 2, "nightlife", { vibe_tags: ["live_music"] }), gem(GEM.lux, 3, "viewpoint", { price_range: "$$$" }), gem(GEM.low, 4, "viewpoint", { submitted_by: LOW })],
    events: [event(EVENT.museum, 5, "Museum tour", "Culture"), event(EVENT.club, 6, "Big night", "Nightlife", { tags: ["techno"] }), event(EVENT.wine, 7, "Wine tasting", "Social")],
    places: [place(PLACE.bar, 8, "Da Mario", "bar"), place(PLACE.cafe, 9, "Caffè", "cafe"), place(PLACE.park, 10, "Garden", "park")],
  });
}

let db: ReturnType<typeof world>, failReads: Record<string, number>;
/** The filters the store's fake leaves out, and of a row only the columns that were asked for; `failReads` makes the next reads of a table fail. */
function client(): any {
  return {
    rpc: async () => ({ data: [], error: null }),
    auth: { getUser: async (token: string) => ({ data: { user: { id: token === "other" ? OTHER : ME } }, error: null }) },
    from: (name: string) => {
      const b = db.from(name), more: ((row: Row) => boolean)[] = [];
      let most = Infinity, columns: string[] | null = null;
      const select = b.select;
      b.select = (asked?: string) => { columns = asked && /^[\w, ]+$/.test(asked) ? asked.split(",").map((one) => one.trim()) : null; return select(); };
      b.lt = (key: string, value: any) => { more.push((row) => row[key] < value); return b; };
      b.limit = (n: number) => { most = n; return b; };
      b.not = (key: string, op: string, value: any) => { if (op === "is" && value === null) more.push((row) => row[key] != null); return b; };
      const broken = () => (failReads[name] ?? 0) > 0 && failReads[name]!-- > 0;
      const plain = b.then, single = b.maybeSingle;
      b.maybeSingle = async () => (broken() ? { data: null, error: { message: "down" } } : single());
      b.then = (done: any, failed: any) => plain((read: any) => {
        if (broken()) return { data: null, error: { message: "down" }, count: null };
        const data = Array.isArray(read.data) ? read.data.filter((row: Row) => more.every((test) => test(row))).slice(0, most).map((row: Row) => (columns ? Object.fromEntries(columns.map((one) => [one, row[one]])) : row)) : read.data;
        return { ...read, data, count: data?.length ?? null };
      }).then(done, failed);
      return b;
    },
  };
}
function forget() { invalidateFlagsCache(); _clearProtectedZoneCache(); _resetRateLimit(); }
beforeEach(() => { db = world(); failReads = {}; _setTestClient(client(), true); forget(); });
afterEach(() => { _setTestClient(null as any, false); forget(); });

const save = async (body: object) => {
  const { boost_visibility_enabled: _boost, ...patch } = compassPreferencesPatchSchema.parse(body);
  assert.equal((await saveCompassPreferences(client(), ME, patch)).error, null);
};
async function get(path: string, viewer = "me"): Promise<any> {
  const app = express();
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(mapProjectionRouter, mapTemporalRouter, mapSearchRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, { headers: { authorization: `Bearer ${viewer}` } });
    assert.equal(answer.status, 200, path);
    return await answer.json();
  } finally { server.close(); }
}
const BOX = "bbox=12.4,41.8,12.6,42.0";
const map = (more = "", viewer = "me") => get(`/map/projection?${BOX}&zoom=16&kinds=hidden_gem,event,place,saved_place${more}`, viewer);
const bare = (id: string) => id.replace(/^[a-z_]+:/, "");
const pins = async (more = "", viewer = "me") => new Set<string>((await map(more, viewer)).objects.map((one: any) => bare(one.id)));
const ALL = [...Object.values(GEM), ...Object.values(EVENT), ...Object.values(PLACE)];
const same = (shown: Set<string>, expected: string[], when: string) => assert.deepEqual([...shown].sort(), [...expected].sort(), when);

async function proves(on: object, off: object, gone: string[]) {
  same(await pins(), ALL, "before");
  await save(on);
  const left = ALL.filter((id) => !gone.includes(id));
  same(await pins(), left, "after saving");
  same(await pins(), left, "after a refresh");
  same(await pins("", "other"), ALL, "for somebody else");
  await save(off);
  same(await pins(), ALL, "after switching back");
}

describe("the choices on the map", () => {
  it("a hidden category: its gems, events and places", () => proves(
    { list_changes: { hidden_categories: { add: ["nightlife"] } } }, { list_changes: { hidden_categories: { remove: ["nightlife"] } } }, [GEM.bar, EVENT.club, PLACE.bar]));
  it("a muted topic: the tags of an event and of a gem", () => proves(
    { list_changes: { muted_hashtags: { add: ["techno", "live_music"] } } }, { list_changes: { muted_hashtags: { remove: ["techno", "live_music"] } } }, [GEM.bar, EVENT.club]));
  it("an excluded budget", () => proves({ exclude_budget_styles: ["luxury"] }, { exclude_budget_styles: [] }, [GEM.lux]));
  it("no alcohol", () => proves({ avoid_styles: ["alcohol"] }, { avoid_styles: [] }, [GEM.bar, EVENT.club, EVENT.wine, PLACE.bar]));
  it("cautious: nothing of somebody with a low trust score", () => proves({ safety_preference: "cautious" }, { safety_preference: "standard" }, [GEM.low]));

  it("a saved gem, an event they go to and a place in their plan stay; so does what they opened by link", async () => {
    await save({ list_changes: { hidden_categories: { add: ["nightlife"] } } });
    db.tables.hidden_gem_saves = [{ gem_id: GEM.bar, user_id: ME }];
    db.tables.event_rsvps = [{ event_id: EVENT.club, user_id: ME, status: "going" }];
    same(await pins(), ALL.filter((id) => id !== PLACE.bar), "saved and joined");
    same(await pins(`&show=${PLACE.bar}`), ALL, "opened by link, by its bare id");
    same(await pins(`&show=place:${PLACE.bar}`), ALL, "picked in the search");
    db.tables.trip_members = [{ trip_id: TRIP, user_id: ME, role: "member", status: "accepted" }, { trip_id: TRIP, user_id: VERA, role: "owner", status: "accepted" }];
    db.tables.trips = [{ id: TRIP, owner_id: VERA }];
    const item = { id: uuid(92), trip_id: TRIP, creator_id: VERA, title: "Da Mario", source_type: "place", source_id: `db/${PLACE.bar}`, visibility: "members", privacy_scope: "crew", location_is_private: false, removed_at: null };
    db.tables.trip_plan_items = [item];
    same(await pins(), ALL, "in the plan of their trip");
    db.tables.trip_plan_items = [{ ...item, privacy_scope: "private" }];
    same(await pins(), ALL.filter((id) => id !== PLACE.bar), "somebody else's private plan is not betrayed by a pin");
  });

  it("switching on exactly the hidden category shows it, and only that one", async () => {
    await save({ list_changes: { hidden_categories: { add: ["nightlife", "cafe", "hidden_gem"] } } });
    same(await pins("&category=nightlife"), [EVENT.museum, EVENT.club, EVENT.wine, PLACE.bar, PLACE.park], "nightlife is on");
    same(await pins("&category=hidden_gems"), [GEM.view, GEM.lux, GEM.low, EVENT.museum, EVENT.wine, PLACE.park], "gems are on");
    same(await pins(), [EVENT.museum, EVENT.wine, PLACE.park], "neither");
  });

  it("a group counts what is left, and what is left of too small a group is not counted at all", async () => {
    const cell = (cafes: number) => Array.from({ length: 20 }, (_, n) => ({ ...world().tables.places![0]!, id: uuid(200 + n), primary_category: n < cafes ? "cafe" : "bar" }));
    const wide = (viewer = "me") => get(`/map/projection?${BOX}&zoom=8&kinds=place`, viewer);
    const text = (answer: any) => JSON.stringify(answer.objects);
    db.tables.places = cell(16);
    assert.match(text(await wide()), /from 20 nearby/);
    await save({ avoid_styles: ["alcohol"] });
    assert.match(text(await wide()), /from 16 nearby/);
    assert.match(text(await wide("other")), /from 20 nearby/);
    db.tables.places = cell(3);
    assert.doesNotMatch(text(await wide()), /nearby signals/);
  });

  it("choices that cannot be read once are read again; twice: the closed ones, the map is not empty and says which layers may be short", async () => {
    await save({ list_changes: { hidden_categories: { add: ["nightlife"] } } });
    failReads = { compass_user_preferences: 1 };
    const again = await map();
    assert.equal(again.suggestionChoices, undefined);
    assert.ok(again.sources.includes("gems"));
    failReads = { compass_user_preferences: 2 };
    const closed = await map();
    assert.equal(closed.enabled, true);
    assert.equal(closed.suggestionChoices.readable, false);
    assert.deepEqual(closed.sources.filter((one: string) => ["gems", "events", "places"].includes(one)), []);
    assert.ok(closed.sources.includes("saved"), "their own things do not depend on it");
    same(new Set(closed.objects.map((one: any) => bare(one.id))), ALL.filter((id) => ![GEM.bar, GEM.low, EVENT.club, EVENT.wine, PLACE.bar].includes(id)), "the closed choices");
  });

  it("the list without a word obeys the choices, a typed search does not", async () => {
    await save({ list_changes: { hidden_categories: { add: ["nightlife"] } } });
    const found = async (more: string) => new Set<string>((await get(`/map/search?lat=41.9&lng=12.5${more}`)).results.map((one: any) => one.id));
    const suggested = await found("&types=gem,event");
    assert.equal(suggested.has(GEM.bar) || suggested.has(EVENT.club), false);
    assert.equal(suggested.has(GEM.view) && suggested.has(EVENT.museum), true);
    assert.deepEqual([...await found("&types=event&q=Big night")], [EVENT.club]);
  });

  it("the forecast of the time machine obeys them too", async () => {
    const titles = async () => JSON.stringify((await get(`/map/projection/temporal?${BOX}&zoom=16&offsetMinutes=240&kinds=prediction`)).objects);
    assert.match(await titles(), /Big night/);
    await save({ list_changes: { hidden_categories: { add: ["nightlife"] } } });
    const after = await titles();
    assert.doesNotMatch(after, /Big night/);
    assert.match(after, /Museum tour/);
  });
});

// The owner's answer of 2027-01-01. Which rows are one place is lib/discoverySentAway.ts; here: that the map asks.
describe("the places that somebody sent away", () => {
  const PICK = uuid(61), DAY = 24 * 60;
  const inDiscovery = (...ids: string[]) => { db.tables.rank_events = ids.map((id, n) => ({ id: uuid(70 + n), user_id: ME, item_id: id, surface: "discovery", outcome: "dismiss", served_at: soon(-1) })); };
  const inCompass = (...ids: string[]) => { db.tables.compass_user_preferences = [{ user_id: ME, ignored_item_ids: ids }]; };
  /** A pick of a traveler beside the café. */
  const pick = (more: Row): Row => ({ id: PICK, name: "Another name", city: "Rome", category: "cafe", place_type: null, ...at(9), tag: null, source: "user", osm_id: null, canonical_location_id: null, status: "active", ...more });
  const without = (...gone: string[]) => ALL.filter((id) => !gone.includes(id));
  /** What was seen at a place this time yesterday. */
  const covering = (id: string): Row => ({ subject_id: id, claim_type: "crowd.level", value: { level: "busy" }, confidence_band: "strong", privacy_eligible: true, observed_at: soon(-24.5), expires_at: soon(-23.5) });
  const past = (viewer = "me") => get(`/map/projection/temporal?${BOX}&zoom=16&offsetMinutes=-${DAY}&kinds=place`, viewer);
  const titles = (answer: any) => answer.objects.map((one: any) => one.title).sort();

  it("gone, however it was sent away, for that person only, and back when it is taken back", async () => {
    const ways: Array<[string, () => void]> = [
      ["on a card of Discovery", () => inDiscovery(`db/${PLACE.cafe}`)],
      ["in the menu of Compass", () => inCompass(`place:${PLACE.cafe}`)],
      ["as a pick that is linked to it", () => { db.tables.discovery_places = [pick({ canonical_location_id: PLACE.cafe })]; inDiscovery(`db/${PICK}`); }],
      ["as a row of the map data that is linked to it", () => { db.tables.external_place_references = [{ provider: "osm", provider_place_id: "node/5", place_id: PLACE.cafe }]; inDiscovery("node/5"); }],
      ["as a pick with its name, at its spot", () => { db.tables.discovery_places = [pick({ name: "Caffè" })]; inDiscovery(`db/${PICK}`); }],
    ];
    for (const [way, sendAway] of ways) {
      db = world(); _setTestClient(client(), true); forget();
      same(await pins(), ALL, `${way}: before`);
      sendAway();
      same(await pins(), without(PLACE.cafe), way);
      same(await pins("", "other"), ALL, `${way}: for somebody else`);
      inDiscovery(); inCompass();
      same(await pins(), ALL, `${way}: taken back`);
    }
  });

  it("beside a hidden category, and also where its own category is switched on", async () => {
    inCompass(`place:${PLACE.cafe}`);
    await save({ list_changes: { hidden_categories: { add: ["nightlife", "cafe"] } } });
    same(await pins("&category=cafe"), without(PLACE.cafe, PLACE.bar, GEM.bar, EVENT.club), "the category is on, the place is not");
  });

  it("what is saved, in their plan or opened by link stays, and so does the saved pin", async () => {
    inDiscovery(`db/${PLACE.cafe}`);
    same(await pins(`&show=${PLACE.cafe}`), ALL, "opened by link");
    same(await pins(`&show=${PLACE.bar}`), without(PLACE.cafe), "another one was opened");
    db.tables.wishlist_places = [{ user_id: ME, place_id: `db/${PLACE.cafe}` }];
    assert.ok((await pins()).has(PLACE.cafe), "saved");
    db.tables.wishlist_places = [];
    db.tables.trip_members = [{ trip_id: TRIP, user_id: ME, role: "member", status: "accepted" }, { trip_id: TRIP, user_id: VERA, role: "owner", status: "accepted" }];
    db.tables.trips = [{ id: TRIP, owner_id: VERA }];
    db.tables.trip_plan_items = [{ id: uuid(92), trip_id: TRIP, creator_id: VERA, title: "Caffè", source_type: "place", source_id: `db/${PLACE.cafe}`, visibility: "members", privacy_scope: "crew", location_is_private: false, removed_at: null }];
    same(await pins(), ALL, "in the plan of their trip");
  });

  it("it stays too where it is saved, planned or opened under the id of another row of the same place", async () => {
    db.tables.discovery_places = [pick({ canonical_location_id: PLACE.cafe })];
    inDiscovery(`db/${PICK}`, `db/${PLACE.park}`);
    same(await pins(), without(PLACE.cafe, PLACE.park), "precondition");
    same(await pins(`&show=db/${PICK}`), without(PLACE.park), "opened by link, as the pick");
    db.tables.wishlist_places = [{ user_id: ME, place_id: `db/${PICK}` }];
    same(new Set([...(await pins())].filter((id) => id !== `dp:${PICK}`)), without(PLACE.park), "saved, as the pick, beside its saved pin");
    db.tables.wishlist_places = [];
    db.tables.trip_members = [{ trip_id: TRIP, user_id: ME, role: "owner", status: "accepted" }];
    db.tables.trips = [{ id: TRIP, owner_id: ME }];
    db.tables.trip_plan_items = [{ id: uuid(92), trip_id: TRIP, creator_id: ME, title: "Caffè", source_type: "place", source_id: `db/${PICK}`, visibility: "members", privacy_scope: "crew", location_is_private: false, removed_at: null }];
    same(await pins(), without(PLACE.park), "in the plan of their trip, as the pick");
  });

  it("so does one that only its name joins to what was sent away, under each id of either", async () => {
    db.tables.discovery_places = [pick({ name: "Caffè", osm_id: "node/5" })];
    inDiscovery(`db/${PICK}`);
    same(await pins(), without(PLACE.cafe), "precondition");
    for (const id of [`db/${PLACE.cafe}`, `db/${PICK}`, "node/5"]) same(await pins(`&show=${id}`), ALL, id);
    same(await pins("&show=node/6"), without(PLACE.cafe), "an id of another place");
    db.tables.discovery_places.push(pick({ id: uuid(63), name: "Caffè" }), pick({ id: uuid(64), canonical_location_id: PLACE.cafe }));
    inDiscovery(`db/${PICK}`, `db/${uuid(63)}`, `db/${uuid(64)}`); // the links name one pick of it, and the name two more
    same(await pins(), without(PLACE.cafe), "sent away three times");
    for (const id of [PICK, uuid(63), uuid(64)]) same(await pins(`&show=db/${id}`), ALL, `three times, and opened as ${id}`);
  });

  it("a hotel is not its bar, as the registry has it", async () => {
    db.tables.discovery_places = [pick({ name: "Da Mario", category: "hotel", ...at(8) })];
    inDiscovery(`db/${PICK}`);
    same(await pins(), ALL, "the same name at the same spot, and another sort of place");
    db.tables.discovery_places = [pick({ id: uuid(62), name: "Da Mario", category: "nightlife", ...at(8) })];
    inDiscovery(`db/${uuid(62)}`);
    same(await pins(), without(PLACE.bar), "the same sort of place");
  });

  it("by its name, a park reaches farther than a café, also in the past of the time machine", async () => {
    const away = (n: number) => ({ lat: at(n).lat + 0.0018, lng: at(n).lng }); // 200 meters
    db.tables.discovery_places = [pick({ name: "Garden", category: null, ...away(10) }), pick({ id: uuid(62), name: "Caffè", category: null, ...away(9) })];
    db.tables.intel_state_snapshot_versions = [covering(PLACE.cafe), covering(PLACE.park)];
    inDiscovery(`db/${PICK}`, `db/${uuid(62)}`);
    same(await pins(), without(PLACE.park), "now");
    assert.deepEqual(titles(await past()), ["Caffè"]);
  });

  it("a group does not count it", async () => {
    db.tables.places = Array.from({ length: 20 }, (_, n) => ({ ...world().tables.places![0]!, id: uuid(200 + n), name: `Bar ${n}` }));
    const wide = async (viewer = "me") => JSON.stringify((await get(`/map/projection?${BOX}&zoom=8&kinds=place`, viewer)).objects);
    assert.match(await wide(), /from 20 nearby/);
    inDiscovery(`db/${uuid(200)}`, `db/${uuid(201)}`);
    assert.match(await wide(), /from 18 nearby/);
    assert.match(await wide("other"), /from 20 nearby/);
  });

  it("it cannot be read what was sent away: the places are there and not claimed as read, and no other layer is doubted", async () => {
    for (const [table, gone] of [["rank_events", PLACE.cafe], ["external_place_references", PLACE.park]] as const) { // two places, because links that were read are kept for a while
      inDiscovery(`db/${gone}`);
      failReads = { [table]: 9 };
      const answer = await map();
      assert.equal(answer.sources.includes("places"), false, table);
      assert.ok(["gems", "events", "saved"].every((one) => answer.sources.includes(one)), table);
      assert.equal(answer.suggestionChoices, undefined, table);
      same(new Set(answer.objects.map((one: any) => bare(one.id))), table === "rank_events" ? ALL : without(gone), table);
      failReads = {};
      assert.ok((await map()).sources.includes("places"), `${table}: read again`);
    }
  });

  it("where the area has no place, there is nothing that could have been sent away", async () => {
    db.tables.places = [];
    failReads = { rank_events: 9 };
    assert.ok((await map()).sources.includes("places"));
  });

  it("the past of the time machine leaves it out too, and does not claim to be whole when it cannot be read", async () => {
    db.tables.intel_state_snapshot_versions = [covering(PLACE.cafe), covering(PLACE.park)];
    assert.deepEqual(titles(await past()), ["Caffè", "Garden"]);
    inCompass(`place:${PLACE.cafe}`);
    assert.deepEqual(titles(await past()), ["Garden"]);
    assert.deepEqual(titles(await past("other")), ["Caffè", "Garden"]);
    failReads = { rank_events: 9 };
    const unread = await past();
    assert.deepEqual([unread.history.available, titles(unread), unread.sources], [true, ["Garden"], []], "what Compass knows is gone, and the answer is not claimed as read");
    failReads = {};
    assert.deepEqual((await past()).sources, ["history"]);
  });
});

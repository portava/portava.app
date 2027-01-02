/**
 * The trips and events of a hashtag tell no more than their own pages: no town
 * that the organizer of a trip does not show, and no event whose page is closed
 * to the reader. And what counts the uses in a town leaves out those whose town
 * the reader may not see.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/hashtagFeedClosedDetails.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshWorld, openDoors, person, seatRow, thing, tripRow, type Doors, type Row } from "./helpers/tripDoorsWorld.js";

const PEOPLE = { host: person(1), crew: person(2), stranger: person(3) };
const TAG = thing(50), EVENT = thing(51);
let doors: Doors;
before(async () => { doors = await openDoors(["routes/hashtags"]); });
after(() => doors.close());

function world(kind: string, id: string) {
  const w = freshWorld(PEOPLE);
  w.tables.hashtags = [{ id: TAG, slug: "harvest", is_blocked: false }];
  w.tables.hashtag_usage = [{ hashtag_id: TAG, source_type: kind, source_id: id, city: null, created_at: "2026-01-02T00:00:00Z" }];
  for (const t of ["event_roles", "circle_memberships"]) w.tables[t] ??= [];
  return w;
}
const feed = async (who: string, tab: string) => {
  const r = await doors.ask(who, `/hashtags/harvest/feed?tab=${tab}`);
  assert.equal(r.status, 200, r.text);
  return r.body.items as Row[];
};

describe("the trips of a hashtag", () => {
  const trip = (over: Row) => {
    const w = world("trip", thing(1)), row = tripRow({ owner_id: PEOPLE.host, visibility: "public", ...over });
    w.tables.trips = [row];
    w.tables.trip_members = [seatRow(row, PEOPLE.host, "owner"), seatRow(row, PEOPLE.crew)];
    return w;
  };
  it("name the town when the organizer shows it", async () => {
    trip({});
    assert.equal((await feed("stranger", "trips"))[0]!.destination, "Kyoto");
  });
  it("do not name a town that is not shown, except to those on the trip", async () => {
    trip({ show_destination_city: false });
    const told: Row = {};
    for (const who of Object.keys(PEOPLE)) { const [item] = await feed(who, "trips"); assert.equal(item!.name, "Harvest"); told[who] = item!.destination; }
    assert.deepEqual(told, { host: "Kyoto", crew: "Kyoto", stranger: null });
  });

  /** The page of one town, one trip long: also its length and its cursor would tell that there is one. */
  const inTown = async (who: string, town: string, limit = 1) => {
    const r = await doors.ask(who, `/hashtags/harvest/feed?tab=trips&scope=city&city=${town}&limit=${limit}`);
    assert.equal(r.status, 200, r.text);
    return r.body;
  };
  const NOBODY = { items: [], posts: [], hasMore: false, nextCursor: null, tab: "trips", scope: "city" };
  const use = (id: string, created_at = new Date().toISOString()) => ({ hashtag_id: TAG, source_type: "trip", source_id: id, city: "Kyoto", created_at });
  const closed: Row[] = [{ show_destination_city: false }, { visibility: "private" }];

  it("are found by their town by whoever may see it", async () => {
    trip({}).tables.hashtag_usage = [use(thing(1))];
    for (const who of Object.keys(PEOPLE)) assert.deepEqual((await inTown(who, "Kyoto")).items.map((item: Row) => item.id), [thing(1)], who);
  });
  for (const over of closed) {
    it(`are not found by a town that this reader may not see: ${Object.keys(over)[0]}`, async () => {
      trip(over).tables.hashtag_usage = [use(thing(1))];
      assert.deepEqual(await inTown("stranger", "Kyoto"), NOBODY);
      assert.deepEqual(await inTown("stranger", "Osaka"), NOBODY);
      for (const who of ["host", "crew"]) assert.deepEqual((await inTown(who, "Kyoto")).items.map((item: Row) => item.destination), ["Kyoto"], who);
    });
    it(`do not count for the town of the hashtag's head either: ${Object.keys(over)[0]}`, async () => {
      trip(over).tables.hashtag_usage = [use(thing(1))];
      const told: Row = {};
      for (const who of Object.keys(PEOPLE)) { const r = await doors.ask(who, `/hashtags/harvest/by-id/${TAG}`); assert.equal(r.status, 200, r.text); told[who] = r.body.topCity; }
      assert.deepEqual(told, { host: "Kyoto", crew: "Kyoto", stranger: null });
    });
  }
  it("that are left out of a town do not end its list", async () => {
    const w = trip({ show_destination_city: false });
    w.tables.trips!.push(tripRow({ id: thing(2), title: "Open", owner_id: PEOPLE.host, visibility: "public" }));
    w.tables.hashtag_usage = [use(thing(1)), use(thing(2), "2026-01-01T00:00:00+00:00")];
    const page = await inTown("stranger", "Kyoto");
    assert.deepEqual([page.items.map((item: Row) => item.name), page.nextCursor], [["Open"], "2026-01-01T00:00:00+00:00"]);
  });
  it("that are left out of a town do not end its list, however many they are", async () => {
    const w = trip({}), many = Array.from({ length: 200 }, (_, n) => thing(100 + n));
    w.tables.trips!.push(...many.map((id) => tripRow({ id, owner_id: PEOPLE.host, visibility: "public", show_destination_city: false })));
    w.tables.hashtag_usage = [...many.map((id, n) => use(id, new Date(Date.now() - n * 1_000).toISOString())), use(thing(1), new Date(Date.now() - 1_000_000).toISOString())];
    assert.deepEqual((await inTown("stranger", "Kyoto", 20)).items.map((item: Row) => item.id), [thing(1)]);
    const head = await doors.ask("stranger", `/hashtags/harvest/by-id/${TAG}`);
    assert.deepEqual([head.status, head.body.topCity], [200, null]);
    w.tables.trips!.forEach((row) => { row.show_destination_city = true; });
    assert.equal((await doors.ask("stranger", `/hashtags/harvest/by-id/${TAG}`)).body.topCity, "Kyoto");
  });
  it("of a town are not called none when the trips cannot be read", async () => {
    const w = trip({});
    w.tables.hashtag_usage = [use(thing(1))];
    w.readErrors.trips = { code: "57014", message: "canceled" };
    const r = await doors.ask("stranger", "/hashtags/harvest/feed?tab=trips&scope=city&city=Kyoto");
    assert.equal(r.status, 503, r.text);
  });
});

/** The lists that count the uses in a town. A rare word on one of them tells the town as well as its name would. */
describe("the hashtags of a town", () => {
  const RARE = TAG, COMMON = thing(52), HERE = "Kyoto", NOWHERE = "Osaka";
  const use = (hashtag_id: string, source_type: string, source_id: string, city: string | null = HERE, secondsAgo = 0): Row =>
    ({ hashtag_id, source_type, source_id, author_id: PEOPLE.host, city, created_at: new Date(Date.now() - secondsAgo * 1_000).toISOString() });

  /** The rare word is used once, in Kyoto; the common one has no town. */
  function town(kind: "trip" | "post", over: Row) {
    const w = world(kind, thing(1)), open = { is_blocked: false, is_hidden_from_trending: false };
    w.tables.hashtags = [{ id: RARE, slug: "harvest", name: "harvest", usage_count: 1, ...open }, { id: COMMON, slug: "harvesting", name: "harvesting", usage_count: 9, ...open }];
    w.tables.hashtag_usage = [use(RARE, kind, thing(1)), use(COMMON, "profile", PEOPLE.host, null)];
    const trip = tripRow({ owner_id: PEOPLE.host, visibility: "public", ...(kind === "trip" ? over : {}) });
    w.tables.trips = [trip];
    w.tables.trip_members = [seatRow(trip, PEOPLE.host, "owner"), seatRow(trip, PEOPLE.crew)];
    w.tables.posts = [{ id: thing(1), author_id: PEOPLE.host, like_count: 0, comment_count: 0, status: "active", post_status: "published", visibility: "public", location_privacy_mode: "none", ...(kind === "post" ? over : {}) }];
    return w;
  }
  const answer = async (who: string, path: string) => { const r = await doors.ask(who, `/hashtags/${path}`); assert.equal(r.status, 200, r.text); return r.body; };
  const slugs = (tags: Row[]) => tags.map((tag) => tag.slug);
  const trending = async (who: string, city: string, scope = "city") => {
    const { city: asked, ...told } = await answer(who, `trending?scope=${scope}&city_id=${city}`);
    assert.equal(asked, city);
    return told;
  };

  const cases: [name: string, kind: "trip" | "post", over: Row, to: string[]][] = [
    ["a public trip that shows its town", "trip", {}, ["host", "crew", "stranger"]],
    ["a trip that does not show its town", "trip", { show_destination_city: false }, ["host", "crew"]],
    ["a private trip", "trip", { visibility: "private" }, ["host", "crew"]],
    ["a post that shows its town", "post", { location_privacy_mode: "city_only" }, ["host", "crew", "stranger"]],
    ["a post that hides its town", "post", { location_privacy_mode: "hidden" }, []],
    ["a deleted post", "post", { status: "deleted" }, []],
    ["a post that is not out yet", "post", { post_status: "pending_delay" }, ["host"]],
    ["a post for followers", "post", { visibility: "followers_only" }, ["host"]],
  ];
  for (const [name, kind, over, to] of cases) for (const who of Object.keys(PEOPLE)) {
    const told = to.includes(who);
    it(`${told ? "count" : "do not count"} ${name}, trending for the ${who}`, async () => {
      town(kind, over);
      const here = await trending(who, HERE), nowhere = await trending(who, NOWHERE);
      if (told) assert.deepEqual([here.scope, slugs(here.trending)], ["city", ["harvest"]]);
      else assert.deepEqual(here, nowhere, "as in a town where nothing is");
    });
    it(`${told ? "count" : "do not count"} ${name}, by the score in all towns for the ${who}`, async () => {
      town(kind, over);
      const [here, nowhere] = [await trending(who, HERE, "global"), await trending(who, NOWHERE, "global")];
      if (told) assert.notDeepEqual(here, nowhere);
      else assert.deepEqual(here, nowhere);
    });
    it(`${told ? "count" : "do not count"} ${name}, by the order in which they are suggested to the ${who}`, async () => {
      town(kind, over);
      const [here, nowhere] = [await answer(who, `suggestions?q=harvest&city=${HERE}`), await answer(who, `suggestions?q=harvest&city=${NOWHERE}`)];
      assert.deepEqual([slugs(here.suggestions), slugs(nowhere.suggestions)], [told ? ["harvest", "harvesting"] : ["harvesting", "harvest"], ["harvesting", "harvest"]]);
    });
  }

  it("do not count a post of a private account for a stranger", async () => {
    town("post", {}).tables.profiles.find((one) => one.id === PEOPLE.host)!.is_private = true;
    assert.deepEqual(await trending("stranger", HERE), await trending("stranger", NOWHERE));
    assert.deepEqual(slugs((await trending("host", HERE)).trending), ["harvest"]);
  });

  const DOORS = [`trending?scope=city&city_id=${HERE}`, `trending?scope=global&city_id=${HERE}`, `suggestions?q=harvest&city=${HERE}`];
  for (const [kind, table] of [["trip", "trips"], ["trip", "trip_members"], ["post", "posts"]] as const) it(`are not called none when ${table} cannot be read`, async () => {
    town(kind, {}).readErrors[table] = { code: "57014", message: "canceled" };
    for (const path of DOORS) {
      const r = await doors.ask("stranger", `/hashtags/${path}`);
      assert.equal(r.status, 503, `${path}: ${r.text}`);
    }
  });
  it("are not suggested as if none were used there when the uses cannot be read", async () => {
    town("trip", {}).readErrors.hashtag_usage = { code: "57014", message: "canceled" };
    assert.equal((await doors.ask("stranger", `/hashtags/suggestions?q=harvest&city=${HERE}`)).status, 503);
    assert.deepEqual(slugs((await answer("stranger", "suggestions?q=harvest")).suggestions), ["harvesting", "harvest"], "without a town they are not asked for");
  });

  it("are counted from many uses with few reads, and those left out do not hide the others", async () => {
    const w = town("trip", {}), many = Array.from({ length: 600 }, (_, n) => thing(100 + n));
    w.tables.trips!.push(...many.map((id) => tripRow({ id, owner_id: PEOPLE.host, visibility: "public", show_destination_city: false })));
    w.tables.hashtag_usage = [...many.map((id, n) => use(COMMON, "trip", id, HERE, n)), use(RARE, "trip", thing(1), HERE, 1_000)];
    const from = w.client.from.bind(w.client);
    let reads = 0;
    (w.client as any).from = (table: string) => { if (["trips", "trip_members"].includes(table)) reads++; return from(table); };
    for (const path of DOORS) {
      reads = 0;
      const [first] = slugs(Object.values(await answer("stranger", path)).find(Array.isArray)!);
      assert.ok(reads > 0 && reads <= 10, `${path}: ${reads} reads`);
      if (!path.includes("global")) assert.equal(first, "harvest", path);
    }
  });
});

describe("the events of a hashtag", () => {
  const event = (over: Row) => {
    const w = world("event", EVENT);
    w.tables.events = [{ id: EVENT, title: "Lantern night", location_name: "Shijo 12", starts_at: "2099-01-01T10:00:00Z", ends_at: null, host_id: PEOPLE.host, location_lat: null, location_lng: null,
      state: "open", visibility: "public", circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, ...over }];
    return w;
  };
  it("are listed when everybody may open them", async () => {
    event({});
    assert.deepEqual((await feed("stranger", "events")).map((e) => e.name), ["Lantern night"]);
  });
  for (const over of [{ visibility: "invite_only" }, { visibility: "friends_only" }, { visibility: "circle", circle_id: PEOPLE.host }, { visibility: "trip", trip_id: thing(1) }, { state: "draft" }, { state: "cancelled" }]) {
    it(`leave out one whose page is closed: ${Object.values(over)[0]}`, async () => {
      event(over);
      assert.deepEqual(await feed("stranger", "events"), []);
      assert.deepEqual((await feed("host", "events")).map((e) => e.name), ["Lantern night"]);
    });
  }
  it("say so when it cannot be read who may open them", async () => {
    const w = event({ visibility: "invite_only" }), from = w.client.from.bind(w.client);
    (w.client as any).from = (table: string) => { if (table === "event_roles") throw new Error("not reachable"); return from(table); };
    const r = await doors.ask("stranger", "/hashtags/harvest/feed?tab=events");
    assert.equal(r.status, 503, r.text);
    assert.ok(!r.text.includes("Lantern"));
  });
});

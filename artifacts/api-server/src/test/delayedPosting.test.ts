/**
 * "Use delayed posting by default": saved through the page's own store, posted
 * through the publishing route, and looked at by a second person.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { runDelayedPostPublisher } from "../lib/delayedPostPublisher.js";
import { heldColumns, newPostMode, WAIT_WITHOUT_POSITION_MS } from "../lib/delayedPosting.js";
import { UNWATCHED_WAIT_HOURS } from "../../../../travel-buddy-standalone/src/services/media/mediaPrivacy.ts";
import { saveCompassPreferences } from "../compass/CompassPreferencesStore.js";
import postsRouter from "../routes/posts.js";
import postcardsRouter, { autoPublishLegacyPostcard } from "../routes/postcards.js";
import passportRouter from "../routes/passport.js";
import locationRouter from "../routes/location.js";
import highlightsRouter from "../routes/highlights.js";
import storiesRouter from "../routes/stories.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import { makeChoicesDb, type ChoicesDb } from "./helpers/choicesDb.js";

const ANA = "a0000000-0000-4000-8000-000000000001", BEN = "b0000000-0000-4000-8000-000000000002";
const person = (id: string, handle: string) => ({
  id, handle, username: handle, name: handle, account_status: "active", user_account_states: [], is_private: false, passport_visibility: "public",
});

let world: ChoicesDb, base = "", server: http.Server, ids = 0;

function fresh() {
  world = makeChoicesDb({
    profiles: [person(ANA, "ana"), person(BEN, "ben")], posts: [], compass_user_preferences: [], highlights: [], stories: [],
    feature_flags: ["stories_enabled", "hidden_gems_enabled", "hidden_gem_verification_enabled", "hidden_gems_pulse_enabled"].map((flag) => ({ flag, enabled: true })),
  });
  const from = world.from.bind(world);
  // What the database fills in itself.
  world.from = (table: string) => {
    const b = from(table), insert = b.insert;
    b.insert = (sent: any) => insert([sent].flat().map((row: any) => ({
      id: `c0000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, created_at: new Date().toISOString(), deleted_at: null,
      ...(table === "posts" ? { status: "active", location_privacy_mode: "none", post_status: "published", exited_geofence_at: null, publish_after_exit: false } : {}), ...row,
    })));
    return b;
  };
  Object.assign(world, {
    auth: { getUser: async (token: string) => ({ data: { user: { id: token === "ana" ? ANA : BEN } }, error: null }) },
    stamps: [],
    rpc: async (name: string, args: any) => {
      if (name === "upsert_city_stamp") { (world as any).stamps.push(args.p_location_city); return { data: null, error: null }; }
      if (name !== "publish_postcard_draft") return { data: null, error: { message: "no such function", code: "PGRST202" } };
      // As migration 4028: public at once, with the audience that was asked for.
      const post = world.tables.posts!.find((p) => p.id === args.p_post)!;
      if (post.postcard_draft_state === "published") return { data: { ok: true, repeated: true }, error: null };
      Object.assign(post, { postcard_draft_state: "published", visibility: post.postcard_requested_visibility, postcard_requested_visibility: null, post_status: "published", published_at: new Date().toISOString() });
      return { data: { ok: true, repeated: false }, error: null };
    },
  });
  _setTestClient(world, true);
}

const as = async (who: "ana" | "ben", method: string, path: string, body?: object) => {
  const res = await fetch(`${base}/api${path}`, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
};
const setting = (on: boolean) => saveCompassPreferences(world as any, ANA, { delayed_post_default: on });
const hotel = { content: "Checked in", locationName: "Grand Hotel Lisboa", venueName: "Grand Hotel Lisboa", locationCity: "Lisbon", locationCountry: "Portugal", locationLat: 38.71, locationLng: -9.14, locationSource: "gps" };
const cafe = { ...hotel, content: "Coffee", locationName: "Blue Cup", venueName: "Blue Cup" };
const publish = async (body: object) => {
  const made = await as("ana", "POST", "/posts", body);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.id as string;
};
const benSees = async (id: string) => (await as("ben", "GET", `/posts/${id}`)).status === 200;
const anaLeaves = async (postId: string) => {
  assert.equal((await as("ana", "POST", "/location/exit-geofence", { postId, lat: 38.8, lng: -9.3 })).status, 200);
  for (const post of world.tables.posts!) if (post.publish_eligible_at) post.publish_eligible_at = new Date(Date.now() - 1000).toISOString();
  await runDelayedPostPublisher({ client: world });
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  for (const router of [postsRouter, postcardsRouter, passportRouter, locationRouter, highlightsRouter, storiesRouter, hiddenGemsRouter]) app.use("/api", router);
  server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(fresh);

describe("a post", () => {
  it("waits until its author has left, and never names the hotel", async () => {
    await setting(true);
    const id = await publish(hotel);
    assert.equal(await benSees(id), false);
    await anaLeaves(id);
    const seen = await as("ben", "GET", `/posts/${id}`);
    assert.equal(seen.status, 200);
    const post = seen.body.post ?? seen.body;
    assert.deepEqual([post.location_name, post.public_location_label, post.public_lat ?? null], [null, "Lisbon, Portugal", null]);
  });

  it("switched off again, it goes out as it did before", async () => {
    await setting(true);
    await setting(false);
    assert.equal(await benSees(await publish(hotel)), true); // a hotel: at once, with the city only
    assert.equal(await benSees(await publish(cafe)), false); // an exact place always waited
  });

  it("never chosen is the same as off", async () => {
    assert.equal(await benSees(await publish(hotel)), true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none" })), true);
  });

  it("waits when the setting cannot be read", async () => {
    world.unreadable.add("compass_user_preferences");
    assert.equal(await benSees(await publish(hotel)), false);
  });

  it("a place that came without its source waits as well", async () => {
    await setting(true);
    const { locationSource: _, ...unnamed } = cafe;
    assert.equal(await benSees(await publish(unnamed)), false);
  });

  it("the starting value of an older app is not a choice; a tap on now is", async () => {
    await setting(true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none" })), false);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "none", showPlaceNow: true })), true);
    assert.equal(await benSees(await publish({ ...cafe, locationPrivacyMode: "city_only" })), true);
  });

  it("without a place there is nothing to wait for", async () => {
    await setting(true);
    assert.equal(await benSees(await publish({ content: "Hello" })), true);
  });
});

it("the post that Rumazi writes at a hidden gem waits as well", async () => {
  const GEM = "e0000000-0000-4000-8000-000000000001";
  for (const on of [true, false]) {
    fresh();
    await setting(on);
    world.tables.hidden_gems = [{ id: GEM, name: "Quiet cove", city: "Lisbon", country: "Portugal", latitude: 38.71, longitude: -9.14, status: "active", visibility: "public", submitted_by: BEN, sensitivity_level: "public" }];
    const visit = await as("ana", "POST", `/hidden-gems/${GEM}/verify-visit`, { latitude: 38.71, longitude: -9.14, accuracyM: 5 });
    assert.equal(visit.body.ok, true, JSON.stringify(visit.body));
    for (let i = 0; i < 50 && world.tables.posts!.length === 0; i++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(await benSees(world.tables.posts![0]!.id), !on);
  }
});

// The page promises that the place and its town are not shown. The columns were emptied, the sentence stayed.
describe("the post that Rumazi writes at a hidden gem, released without its place", () => {
  const release = async (name: string, own?: string) => {
    fresh();
    await setting(true);
    const GEM = "e0000000-0000-4000-8000-000000000001";
    world.tables.hidden_gems = [{ id: GEM, name, city: "Lisbon", country: "Portugal", latitude: 38.71, longitude: -9.14, status: "active", visibility: "public", submitted_by: BEN, sensitivity_level: "public" }];
    await as("ana", "POST", `/hidden-gems/${GEM}/verify-visit`, { latitude: 38.71, longitude: -9.14, accuracyM: 5 });
    for (let i = 0; i < 50 && world.tables.posts!.length === 0; i++) await new Promise((done) => setTimeout(done, 10));
    const { id } = world.tables.posts![0]!;
    if (own) row(id).content = own;
    const answer = await as("ana", "POST", `/posts/${id}/publish-now-without-location`);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return (await as("ben", "GET", `/posts/${id}`)).body.content as string;
  };
  for (const name of ["Quiet cove", 'The "old" cove in Belem'])
    it(`${name}: names neither the gem nor its town`, async () => assert.equal(await release(name), "Just verified a hidden gem 📍"));
  it("control: words that its author wrote instead stay", async () => assert.equal(await release("Quiet cove", "What a day in Lisbon"), "What a day in Lisbon"));
});

describe("a postcard", () => {
  const draft = async () => {
    const id = `d0000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
    world.tables.posts!.push({
      id, author_id: ANA, content: "Sunset", status: "active", deleted_at: null, visibility: "private", post_status: "draft", postcard_draft_state: "draft",
      postcard_requested_visibility: "public", location_privacy_mode: "none", publish_after_exit: false, exited_geofence_at: null, trip_id: null, add_to_passport: true,
      location_name: "Blue Cup", location_city: "Lisbon", location_country: "Portugal", location_lat: 38.71, location_lng: -9.14, media_urls: [], created_at: new Date().toISOString(),
    });
    (world.tables.post_media ??= []).push({ id, post_id: id, user_id: ANA, processing_status: "ready", moderation_status: "approved", public_url: `post-media/${ANA}/1.jpg`, media_type: "image", sort_order: 0 });
    return id;
  };
  const inPassport = async () => (await as("ben", "GET", "/users/ana/passport/postcards")).body.postcards.length as number;

  it("waits, in the feed and in the passport, and comes out afterwards", async () => {
    await setting(true);
    const id = await draft();
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    assert.equal(world.tables.passport_postcards!.length, 1);
    assert.equal(await benSees(id), false);
    assert.equal(await inPassport(), 0);
    await anaLeaves(id);
    assert.equal(await benSees(id), true);
    assert.equal(await inPassport(), 1);
    // The app may ask again after a lost answer: a postcard that is out stays out.
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    assert.equal(await benSees(id), true);
  });

  it("of a layover that ended goes out: its author has left already", async () => {
    await setting(true);
    const id = await draft();
    Object.assign(row(id), { location_name: null, location_lat: null, location_lng: null, delayed_location_reason: "layover_ended" });
    const answer = await as("ana", "POST", `/postcards/${id}/publish`);
    assert.equal(answer.body.postStatus, "published");
    assert.equal(await benSees(id), true);
  });

  it("without a position waits a day, and says that it waits", async () => {
    await setting(true);
    const id = await draft();
    Object.assign(row(id), { location_lat: null, location_lng: null });
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).body.postStatus, "pending_delay");
    await later(23);
    assert.equal(await benSees(id), false);
    await later(1.1);
    assert.equal(await benSees(id), true);
  });

  it("of an older app that only repeats /complete is finished as well", async () => {
    await setting(true);
    const id = await draft();
    // Where the first try stopped: published, and the write that makes it wait was lost.
    Object.assign(row(id), { postcard_draft_state: "published", postcard_publish_on_complete: true, postcard_requested_visibility: null, post_status: "published", publish_after_exit: true });
    world.tables.delayed_post_location_events = [{ post_id: id, event_type: "created_pending", metadata: { visibility: "public" } }];
    assert.equal(await autoPublishLegacyPostcard(world as any, id, ANA), true);
    assert.deepEqual([row(id).visibility, row(id).post_status], ["public", "pending_location_exit"]);
  });

  it("goes out at once when the setting is off", async () => {
    const id = await draft();
    await as("ana", "POST", `/postcards/${id}/publish`);
    assert.equal(await benSees(id), true);
    assert.equal(await inPassport(), 1);
  });

  it("a publication that broke off is seen by nobody, and the next try finishes it", async () => {
    await setting(true);
    const id = await draft();
    const from = world.from;
    world.from = (table: string) => {
      const b = from(table), update = b.update;
      b.update = (patch: any) => (patch.post_status === "pending_location_exit" ? { eq: () => b.update(patch), then: (done: any) => done({ data: null, error: { message: "gone" } }) } : update(patch));
      return b;
    };
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 503);
    assert.equal(await benSees(id), false);
    world.from = from;
    assert.equal((await as("ana", "POST", `/postcards/${id}/publish`)).status, 200);
    const post = world.tables.posts!.find((p) => p.id === id)!;
    assert.deepEqual([post.visibility, post.post_status], ["public", "pending_location_exit"]);
  });
});

const HOUR = 3_600_000;
const row = (id: string) => world.tables.posts!.find((p) => p.id === id)!;
/** The publisher's next round, after so many hours. */
const later = async (hours: number) => {
  for (const post of world.tables.posts!) if (post.publish_eligible_at) post.publish_eligible_at = new Date(Date.parse(post.publish_eligible_at) - hours * HOUR).toISOString();
  await runDelayedPostPublisher({ client: world });
};
const { locationLat: _lat, locationLng: _lng, ...somewhere } = cafe;

describe("a place that nobody can watch", () => {
  it("the app names the same time as the server", () => assert.equal(UNWATCHED_WAIT_HOURS * HOUR, WAIT_WITHOUT_POSITION_MS));

  it("without a position waits a day, and then goes out as asked", async () => {
    await setting(true);
    const id = await publish({ ...somewhere, locationSource: "manual" });
    await later(23);
    assert.equal(await benSees(id), false);
    await later(1.1);
    assert.equal(await benSees(id), true);
    assert.equal(row(id).location_privacy_mode, "delayed_until_exit");
  });

  it("the same with the setting off, and when it is put back to waiting", async () => {
    const id = await publish({ ...somewhere, locationSource: "manual" });
    assert.equal(row(id).post_status, "pending_delay");
    row(id).publish_eligible_at = null;
    assert.equal((await as("ana", "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "delayed_until_exit" })).status, 200);
    await later(24.1);
    assert.equal(await benSees(id), true);
  });

  it("a country is not left 400 m from its middle", async () => {
    const id = await publish({ ...cafe, locationKind: "country" });
    assert.equal(row(id).post_status, "pending_delay");
  });

  it("a city is watched as widely as a city; an unknown kind is not guessed from the name", async () => {
    const radius = async (kind?: string) => row(await publish({ ...cafe, locationLat: 38.7123, locationLng: -9.1412, locationName: "Lisbon", ...(kind ? { locationKind: kind } : {}) })).geofence_radius_meters;
    assert.ok(await radius("city") >= 25_000);
    assert.equal(await radius(), 400);
    assert.equal(await radius("place"), 400);
  });

  it("a position the server rounded to about 1 km is watched wider by as much, in a post and in what publishes with the setting on", async () => {
    // 38.71, -9.14 can stand for a point 707 m away: with 400 m its author could be outside while still there.
    assert.equal(row(await publish(cafe)).geofence_radius_meters, 400 + 707);
    assert.equal(heldColumns("Blue Cup", { lat: 38.71, lng: -9.14 }).geofence_radius_meters, 400 + 707);
    assert.equal(heldColumns("Blue Cup", { lat: 38.7123, lng: -9.1412 }).geofence_radius_meters, 400);
    assert.equal(heldColumns("Blue Cup", null).geofence_radius_meters, 400);
  });
});

describe("a post that a moderator holds", () => {
  it("is not sent out by its author, neither at once nor by a change of its privacy", async () => {
    await setting(true);
    for (const held of ["pending_safety_review", "private"]) { // private: one that a moderator took down (lib/postRejection.ts)
      const id = await publish(cafe);
      row(id).post_status = held;
      assert.equal((await as("ana", "POST", `/posts/${id}/publish-now-without-location`)).status, 403);
      assert.equal((await as("ana", "PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "city_only" })).status, 403);
      assert.deepEqual([row(id).post_status, await benSees(id)], [held, false]);
    }
  });
});

describe("a place that is only mentioned", () => {
  const PLACE = "f1000000-0000-4000-8000-000000000001", OTHER = "f1000000-0000-4000-8000-000000000002";
  const mention = async (positions: ({ lat: number; lng: number } | null)[]) => {
    world.tables.discovery_places = positions.map((at, i) => ({ id: [PLACE, OTHER][i], name: ["Blue Cup", "Red Cup"][i], city: "Lisbon", place_type: "traveler_pick", status: "active", ...(at ?? { lat: null, lng: null }) }));
    return newPostMode(world as any, ANA, { content: "At @Blue Cup and @Red Cup", entityMentions: positions.map((_, i) => ({ type: "place" as const, id: [PLACE, OTHER][i]!, startChar: i ? 16 : 3, endChar: i ? 24 : 12 })) });
  };
  it("waits; one place with a position is watched, anything else takes a day", async () => {
    await setting(true);
    assert.deepEqual(await mention([{ lat: 38.71, lng: -9.14 }]), { mode: "delayed_until_exit", waits: true, at: { lat: 38.71, lng: -9.14 } });
    assert.deepEqual(await mention([null]), { mode: "delayed_until_exit", waits: true, at: null });
    assert.equal((await mention([{ lat: 38.71, lng: -9.14 }, { lat: 41, lng: -8 }])).at, null);
    await setting(false);
    assert.equal((await mention([null])).waits, false);
  });
});

describe("what others learn from a post that waits", () => {
  const visit = { ...cafe, content: "Coffee with @ben", mediaUrls: ["https://example.com/a.jpg"], userGpsLat: 38.71, userGpsLng: -9.14 };
  const stamps = () => (world as any).stamps.length as number;
  const notices = () => (world.tables.notifications ?? []).filter((n) => n.event_type === "pulse.user_tagged" && n.user_id === BEN).length;
  const nothing = () => assert.deepEqual([stamps(), notices()], [0, 0]);
  const once = () => assert.deepEqual([stamps(), notices()], [1, 1]);

  it("nothing before it is out, and each thing once after its author left", async () => {
    const id = await publish(visit);
    nothing();
    await anaLeaves(id);
    once();
    await runDelayedPostPublisher({ client: world });
    once();
  });

  it("also where the table of place links is not there yet; an unread one tells nobody", async () => {
    const from = world.from;
    const links = (error: object) => { world.from = (table: string) => { if (table !== "post_entity_mentions") return from(table); const b: any = { select: () => b, eq: () => b, then: (done: any) => done({ data: null, error }) }; return b; }; };
    try {
      for (const [error, told] of [[{ code: "SCHEMA_MISSING", message: "awaiting its database upgrade" }, 1], [{ code: "PGRST205", message: "absent" }, 2], [{ code: "SCHEMA_UNKNOWN", message: "unavailable" }, 2]] as const) {
        const id = await publish(visit);
        links(error);
        await anaLeaves(id);
        world.from = from;
        assert.equal(notices(), told, error.code);
      }
    } finally { world.from = from; }
  });

  it("the same for a time that was chosen", async () => {
    const id = await publish({ ...visit, locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + HOUR).toISOString() });
    nothing();
    await later(1.1);
    assert.equal(await benSees(id), true);
    once();
  });

  // Released without its location, it earns no stamp of the town: others see that stamp, and it names the town (owner decision 2026-12-26).
  for (const [how, method, path, body, learned] of [
    ["released now, but for the town", "POST", "publish-now-without-location", {}, [0, 1]], ["changed to city only", "PATCH", "location-privacy", { locationPrivacyMode: "city_only" }, [1, 1]],
  ] as const) it(`the same when it is ${how}`, async () => {
    const id = await publish(visit);
    nothing();
    assert.equal((await as("ana", method, `/posts/${id}/${path}`, body)).status, 200);
    assert.deepEqual([stamps(), notices()], learned);
    await as("ana", method, `/posts/${id}/${path}`, body);
    assert.deepEqual([stamps(), notices()], learned);
  });

  it("sending the same post again while it waits tells nobody either", async () => {
    const again = { ...visit, composerPublicationOperationId: "f2000000-0000-4000-8000-000000000001" };
    const id = await publish(again);
    assert.equal(await publish(again), id);
    nothing();
  });

  it("nobody hears of one that is cancelled", async () => {
    const id = await publish(visit);
    await as("ana", "POST", `/posts/${id}/cancel-delayed-publish`);
    await later(48);
    nothing();
  });

  it("somebody who was blocked in the meantime is not told", async () => {
    const id = await publish(visit);
    world.tables.blocks = [{ id: "b1", blocker_id: BEN, blocked_id: ANA, created_at: new Date().toISOString() }];
    await anaLeaves(id);
    assert.equal(row(id).post_status, "published");
    assert.equal(notices(), 0);
  });

  it("a post that goes out at once tells at once", async () => {
    await publish({ ...visit, locationPrivacyMode: "city_only" });
    once();
  });
});

describe("a post that nothing will ever publish", () => {
  const listed = async () => Object.fromEntries((await as("ana", "GET", "/posts/pending")).body.posts.map((p: any) => [p.id, p.decision_needed]));
  const old = async (change: object) => {
    const id = await publish(cafe);
    Object.assign(world.tables.posts!.find((p) => p.id === id)!, { post_status: "pending_location_exit", publish_after_exit: true, publish_eligible_at: null }, change);
    return id;
  };

  it("is named as such to its author, and is not published behind their back", async () => {
    await setting(true);
    const stuck = [await old({ location_lat: null, location_lng: null }), await old({ geofence_radius_meters: 300_000 }), await old({ post_status: "pending_delay" })];
    assert.deepEqual(await listed(), { [stuck[0]!]: "place", [stuck[1]!]: "place", [stuck[2]!]: "time" });
    await runDelayedPostPublisher({ client: world });
    for (const id of stuck) assert.equal(await benSees(id), false);
    // What the page offers works for them.
    assert.equal((await as("ana", "POST", `/posts/${stuck[0]}/publish-now-without-location`)).status, 200);
    assert.equal((await as("ana", "POST", `/posts/${stuck[1]}/cancel-delayed-publish`)).status, 200);
    assert.deepEqual([await benSees(stuck[0]!), await benSees(stuck[1]!)], [true, false]);
    assert.deepEqual(await listed(), { [stuck[2]!]: "time" });
  });

  it("one that goes out by itself is not: a watched place, a time, the day of waiting", async () => {
    await setting(true);
    const { locationLat: _a, locationLng: _b, ...nowhere } = cafe;
    const ids = [await publish(cafe), await publish(nowhere), await old({ post_status: "pending_safety_review" })];
    assert.deepEqual(await listed(), Object.fromEntries(ids.map((id) => [id, null])));
  });
});

describe("what cannot wait goes out without its place", () => {
  const highlight = { mediaUrl: `post-media/${ANA}/1.jpg`, mediaType: "image/jpeg", caption: "Sunset", locationName: "Blue Cup", locationCity: "Lisbon", locationCountry: "Portugal" };
  const places = () => world.tables.highlights!.map((h) => [h.location_name, h.location_city, h.location_country]);

  it("a Highlight", async () => {
    await setting(true);
    const made = await as("ana", "POST", "/highlights", highlight);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.doesNotMatch(JSON.stringify((await as("ben", "GET", "/highlights/feed")).body), /Blue Cup|Lisbon/);
    await as("ana", "POST", "/highlights", { ...highlight, showPlaceNow: true });
    await setting(false);
    await as("ana", "POST", "/highlights", highlight);
    world.unreadable.add("compass_user_preferences");
    await as("ana", "POST", "/highlights", highlight);
    const all = ["Blue Cup", "Lisbon", "Portugal"], none = [null, null, null];
    assert.deepEqual(places(), [none, all, all, none]);
  });

  it("a story", async () => {
    const story = { mediaUrl: `post-media/${ANA}/1.jpg`, mediaType: "image/jpeg", placeId: "place-1" };
    for (const on of [true, false]) { await setting(on); assert.equal((await as("ana", "POST", "/stories", story)).status, 201); }
    assert.deepEqual(world.tables.stories!.map((s) => s.place_id), [null, "place-1"]);
  });
});
